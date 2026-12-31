import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';
import { normalizePhone } from './config.js';
import { createWaClient } from './waClient.js';
import { createBaileysClient } from './baileysClient.js';
import { createBridgeState } from './bridgeState.js';
import { renderPairPage } from './pairPage.js';

function timingSafeEqualsString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractBearerToken(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return '';
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret) return true;
  if (!rawBody || !signatureHeader || typeof signatureHeader !== 'string') return false;
  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return timingSafeEqualsString(expected, signatureHeader.trim());
}

function formatInboundMessage({ sender, text, mediaType, showSenderHeader }) {
  const safeSender = (sender || 'Instagram').trim();
  const safeText = (text || (mediaType ? `[${mediaType}]` : '[Yeni mesaj]')).trim();
  if (showSenderHeader) {
    return `💜 *${safeSender} (IG)*\n${safeText}`;
  }
  return safeText;
}

function isWindowOpenCommand(text) {
  const normalized = String(text || '').trim().toLocaleLowerCase('tr-TR');
  return normalized === '/ac' || normalized === 'aç' || normalized === 'ac';
}

function buildStatusText(state, config, waStatus) {
  const connected = state.isPhoneConnected();
  const info = state.getPhoneInfo();
  const queueLen = state.getQueueLength();
  const modeLabel =
    config.waMode === 'cloud' ? 'Meta Cloud API' : 'Sınırsız WhatsApp Web (Baileys)';
  const waLabel =
    config.waMode === 'cloud'
      ? '☁️ Cloud API'
      : waStatus?.connected
        ? '✅ Bağlı'
        : '❌ Bağlı değil';
  const lastAt = info.lastNotificationAt
    ? new Date(info.lastNotificationAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })
    : 'henüz yok';
  return [
    '📊 *IG ↔ WA Köprü Durumu*',
    `• Mod: ${modeLabel}`,
    `• WhatsApp: ${waLabel}`,
    `• Telefon: ${connected ? '✅ Bağlı' : '❌ Bağlı değil'}${info.deviceName ? ` (${info.deviceName})` : ''}`,
    `• IG Hızlı Yanıt: ${info.hasReplyAction ? '✅ Hazır' : '⚠️ Bekleniyor (aktif IG bildirimi yok)'}`,
    `• Son gönderen: ${info.lastSender || 'henüz yok'}`,
    `• Son bildirim: ${lastAt}`,
    `• Bekleyen mesaj kuyruğu: ${queueLen}`,
  ].join('\n');
}

/**
 * Creates the Express + WebSocket bridge server.
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {{
 *   fetchFn?: typeof globalThis.fetch,
 *   heartbeatMs?: number,
 *   waClient?: any,
 *   baileysOptions?: object,
 * }} [options]
 */
export function createBridgeServer(config, options = {}) {
  const waMode = config.waMode === 'cloud' ? 'cloud' : 'baileys';
  const normalizedConfig = { ...config, waMode };
  const fetchFn = options.fetchFn || globalThis.fetch;
  const heartbeatMs = options.heartbeatMs ?? 25000;
  const state = createBridgeState();

  /** @type {any} */
  let baileysClient = null;
  /** @type {any} */
  let waClient = options.waClient || null;

  async function flushPendingQueue(toPhone) {
    const items = state.drainInboundQueue();
    if (items.length === 0) return 0;

    let sentCount = 0;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const result = await waClient.sendText(toPhone, item.formatted);
      if (result.ok) {
        sentCount += 1;
      } else {
        // Re-queue remaining unsent items so they are not lost
        for (let j = i; j < items.length; j += 1) {
          state.enqueueInbound(items[j]);
        }
        break;
      }
    }
    return sentCount;
  }

  async function handleIncomingWaMessage(msg) {
    if (!msg || !msg.id) return;
    if (state.markWaMessageSeen(msg.id)) return;

    const senderPhone = normalizePhone(msg.from);
    if (!normalizedConfig.allowedWaPhone || senderPhone !== normalizedConfig.allowedWaPhone) {
      console.warn(`[webhook] İzin verilmeyen numaradan mesaj yoksayıldı: ${senderPhone}`);
      return;
    }

    const to = normalizedConfig.allowedWaPhone;
    const textBody = msg.type === 'text' ? String(msg.text?.body ?? '').trim() : '';

    // Flush any Instagram messages queued while the 24-hour WhatsApp window was closed
    if (state.getQueueLength() > 0) {
      await flushPendingQueue(to);
      if (msg.type === 'text' && isWindowOpenCommand(textBody)) {
        await waClient.sendReaction(to, msg.id, '✅');
        return;
      }
    }

    if (msg.type === 'text') {
      const lower = textBody.toLocaleLowerCase('tr-TR');
      if (lower === '/durum') {
        const waStatus = baileysClient ? baileysClient.getStatus() : null;
        await waClient.sendText(to, buildStatusText(state, normalizedConfig, waStatus));
        return;
      }
      if (lower === '/test') {
        const ws = state.getPhoneSocket();
        if (!ws) {
          await waClient.sendReaction(to, msg.id, '❌');
          await waClient.sendText(
            to,
            'Telefonun şu an köprüye bağlı değil. Android uygulamasını açıp "Köprüyü Başlat" anahtarını kontrol et.'
          );
          return;
        }
        const testId = `ping-${crypto.randomUUID()}`;
        const ackPromise = state.waitForAck(testId, Math.min(normalizedConfig.replyTimeoutMs, 6000));
        const startedAt = Date.now();
        ws.send(JSON.stringify({ type: 'ping_test', testId, timestamp: startedAt }));
        const ack = await ackPromise;
        if (ack.ok) {
          const rttMs = Date.now() - startedAt;
          await waClient.sendReaction(to, msg.id, '✅');
          await waClient.sendText(
            to,
            `✅ Telefon bağlantısı çalışıyor! (Gecikme: ${rttMs} ms)\nIG Hızlı Yanıt: ${
              state.getPhoneInfo().hasReplyAction ? 'Hazır ✅' : 'Aktif bildirim bekleniyor ⚠️'
            }`
          );
        } else {
          await waClient.sendReaction(to, msg.id, '❌');
          await waClient.sendText(to, `❌ Telefon testi başarısız: ${ack.error || 'Bilinmeyen hata'}`);
        }
        return;
      }
      if (isWindowOpenCommand(textBody)) {
        await waClient.sendReaction(to, msg.id, '✅');
        await waClient.sendText(
          to,
          waMode === 'baileys'
            ? '✅ Sınırsız WhatsApp Web modu aktif; 24 saatlik pencere sınırı yok.'
            : '✅ 24 saatlik mesaj penceresi açık. Bekleyen mesaj yok.'
        );
        return;
      }
    }

    if (msg.type !== 'text') {
      await waClient.sendReaction(to, msg.id, '⚠️');
      await waClient.sendText(
        to,
        "Instagram Hızlı Yanıt sadece metin mesajı destekler; fotoğraf/ses göndermek için Instagram'ı açmalısın."
      );
      return;
    }

    if (!textBody) {
      return;
    }

    const ws = state.getPhoneSocket();
    if (!ws) {
      await waClient.sendReaction(to, msg.id, '❌');
      await waClient.sendText(
        to,
        'Telefonun şu an köprüye bağlı değil. Android uygulamasının açık ve internete bağlı olduğundan emin ol.'
      );
      return;
    }

    const replyId = crypto.randomUUID();
    const ackPromise = state.waitForAck(replyId, normalizedConfig.replyTimeoutMs);

    try {
      ws.send(
        JSON.stringify({
          type: 'send_ig_reply',
          replyId,
          text: textBody,
          waMessageId: msg.id,
          timestamp: Date.now(),
        })
      );
    } catch (err) {
      state.resolveAck(replyId, {
        ok: false,
        error: err instanceof Error ? err.message : 'WebSocket gönderim hatası',
      });
    }

    const ack = await ackPromise;
    if (ack && ack.ok) {
      await waClient.sendReaction(to, msg.id, '✅');
    } else {
      await waClient.sendReaction(to, msg.id, '❌');
      await waClient.sendText(
        to,
        `Instagram'a gönderilemedi: ${ack?.error || 'Bilinmeyen hata'}`
      );
    }
  }

  if (!waClient) {
    if (waMode === 'baileys') {
      baileysClient = createBaileysClient(normalizedConfig, {
        ...options.baileysOptions,
        onIncomingMessage: (msg) => handleIncomingWaMessage(msg),
      });
      waClient = baileysClient;
      if (options.baileysOptions?.autoStart !== false) {
        baileysClient.start().catch((err) => {
          console.error('[baileys] Otomatik başlatma hatası:', err);
        });
      }
    } else {
      waClient = createWaClient(normalizedConfig, fetchFn);
    }
  }

  const app = express();
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  function requireBridgeAuth(req, res, next) {
    if (!normalizedConfig.bridgeSecret) {
      return res.status(503).json({ ok: false, error: 'BRIDGE_SECRET sunucuda tanımlı değil.' });
    }
    const token = extractBearerToken(req.headers.authorization);
    if (!token || !timingSafeEqualsString(token, normalizedConfig.bridgeSecret)) {
      return res.status(401).json({ ok: false, error: 'Yetkisiz istek (geçersiz BRIDGE_SECRET).' });
    }
    next();
  }

  function getPublicWaSummary() {
    if (baileysClient) {
      const st = baileysClient.getStatus();
      return { waStatus: st.status, waConnected: st.connected };
    }
    return {
      waStatus: 'cloud',
      waConnected: Boolean(normalizedConfig.waAccessToken && normalizedConfig.waPhoneNumberId),
    };
  }

  app.get('/', (_req, res) => {
    if (waMode === 'baileys') {
      return res.redirect(302, '/pair');
    }
    const summary = getPublicWaSummary();
    return res.json({
      ok: true,
      waMode,
      waStatus: summary.waStatus,
      waConnected: summary.waConnected,
      phoneConnected: state.isPhoneConnected(),
    });
  });

  app.get(['/pair', '/qr'], (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('html').send(renderPairPage({ waMode }));
  });

  app.get('/health', (_req, res) => {
    const summary = getPublicWaSummary();
    res.json({
      ok: true,
      waMode,
      waStatus: summary.waStatus,
      waConnected: summary.waConnected,
      phoneConnected: state.isPhoneConnected(),
      phoneInfo: state.getPhoneInfo(),
      queuedInbound: state.getQueueLength(),
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/api/wa/status', requireBridgeAuth, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (baileysClient) {
      return res.json({
        ok: true,
        waMode,
        allowedWaPhone: normalizedConfig.allowedWaPhone,
        phoneConnected: state.isPhoneConnected(),
        phoneInfo: state.getPhoneInfo(),
        queuedInbound: state.getQueueLength(),
        ...baileysClient.getStatus(),
      });
    }

    return res.json({
      ok: true,
      waMode,
      mode: 'cloud',
      status: 'cloud',
      connected: Boolean(normalizedConfig.waAccessToken && normalizedConfig.waPhoneNumberId),
      connectedPhone: null,
      hasQr: false,
      qrDataUrl: null,
      pairingCode: null,
      lastError: null,
      allowedWaPhone: normalizedConfig.allowedWaPhone,
      phoneConnected: state.isPhoneConnected(),
      phoneInfo: state.getPhoneInfo(),
      queuedInbound: state.getQueueLength(),
    });
  });

  app.post('/api/wa/pair-code', requireBridgeAuth, async (req, res) => {
    if (!baileysClient) {
      return res.status(400).json({
        ok: false,
        error: 'Eşleştirme kodu yalnızca WA_MODE=baileys modunda kullanılabilir.',
      });
    }
    const result = await baileysClient.requestPairingCode(req.body?.phone);
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/wa/reconnect', requireBridgeAuth, async (_req, res) => {
    if (!baileysClient) {
      return res.status(400).json({
        ok: false,
        error: 'Yeniden bağlama yalnızca WA_MODE=baileys modunda kullanılabilir.',
      });
    }
    const status = await baileysClient.reconnect();
    return res.json({ ok: true, ...status });
  });

  app.get('/api/wa/session-export', requireBridgeAuth, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!baileysClient) {
      return res.status(400).json({
        ok: false,
        error: 'Oturum yedeği yalnızca WA_MODE=baileys modunda kullanılabilir.',
      });
    }
    const exported = baileysClient.exportSession();
    if (!exported) {
      return res.status(404).json({
        ok: false,
        error: 'Kayıtlı WhatsApp oturumu bulunamadı. Önce QR veya 8 haneli kod ile eşleştirin.',
      });
    }
    return res.json({ ok: true, ...exported });
  });

  app.post('/api/wa/logout', requireBridgeAuth, async (_req, res) => {
    if (!baileysClient) {
      return res.status(400).json({
        ok: false,
        error: 'Oturum kapatma yalnızca WA_MODE=baileys modunda kullanılabilir.',
      });
    }
    const result = await baileysClient.logout();
    return res.json(result);
  });

  app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (
      mode === 'subscribe' &&
      normalizedConfig.waVerifyToken &&
      typeof token === 'string' &&
      timingSafeEqualsString(token, normalizedConfig.waVerifyToken)
    ) {
      return res.status(200).send(String(challenge ?? ''));
    }
    return res.sendStatus(403);
  });

  app.post('/webhook', (req, res) => {
    if (normalizedConfig.metaAppSecret) {
      const signature = req.headers['x-hub-signature-256'];
      if (!verifyMetaSignature(req.rawBody, signature, normalizedConfig.metaAppSecret)) {
        return res.status(401).json({ ok: false, error: 'Invalid webhook signature' });
      }
    }

    // Respond 200 OK quickly to prevent Meta retries while processing asynchronously
    const body = req.body;
    res.sendStatus(200);

    const messages = [];
    for (const entry of body?.entry || []) {
      for (const change of entry?.changes || []) {
        for (const msg of change?.value?.messages || []) {
          messages.push(msg);
        }
      }
    }

    if (messages.length > 0) {
      Promise.allSettled(messages.map((msg) => handleIncomingWaMessage(msg))).catch((err) => {
        console.error('[webhook] İşleme hatası:', err);
      });
    }
  });

  app.post('/api/forward-to-wa', requireBridgeAuth, async (req, res) => {
    if (!normalizedConfig.allowedWaPhone) {
      return res.status(500).json({ ok: false, error: 'ALLOWED_WA_PHONE sunucuda tanımlı değil.' });
    }

    const { sender, text, mediaType, showSenderHeader, timestamp } = req.body || {};
    const formatted = formatInboundMessage({
      sender,
      text,
      mediaType,
      showSenderHeader: Boolean(showSenderHeader),
    });

    const result = await waClient.sendText(normalizedConfig.allowedWaPhone, formatted);
    if (result.ok) {
      return res.json({ ok: true, messageId: result.messageId, queuedForWindow: false });
    }

    if (result.errorCode === 131047) {
      state.enqueueInbound({
        sender: sender || 'Instagram',
        formatted,
        timestamp: timestamp || Date.now(),
      });
      const templateResult = await waClient.sendFallbackTemplate(
        normalizedConfig.allowedWaPhone,
        formatted
      );
      return res.json({
        ok: true,
        queuedForWindow: true,
        templateSent: templateResult.ok,
        templateError: templateResult.ok ? null : templateResult.errorMessage,
      });
    }

    if (result.errorCode === 'WA_NOT_CONNECTED') {
      return res.status(503).json({
        ok: false,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
    }

    return res.status(502).json({
      ok: false,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    });
  });

  app.post('/api/test-wa', requireBridgeAuth, async (_req, res) => {
    if (!normalizedConfig.allowedWaPhone) {
      return res.status(500).json({ ok: false, error: 'ALLOWED_WA_PHONE sunucuda tanımlı değil.' });
    }

    const result = await waClient.sendText(
      normalizedConfig.allowedWaPhone,
      '✅ IG-WhatsApp Köprü testi başarılı! Bu sohbete cevap yazarak çift yönlü bağlantıyı test edebilirsin.'
    );
    if (result.ok) {
      return res.json({ ok: true, messageId: result.messageId });
    }
    if (result.errorCode === 131047) {
      const tpl = await waClient.sendFallbackTemplate(
        normalizedConfig.allowedWaPhone,
        'IG-WhatsApp Köprü testi'
      );
      return res.json({
        ok: tpl.ok,
        queuedForWindow: true,
        templateSent: tpl.ok,
        errorMessage: tpl.ok
          ? '24 saatlik pencere kapalı olduğu için şablon gönderildi; bu sohbete "aç" yazarak pencereyi açın.'
          : tpl.errorMessage,
      });
    }
    if (result.errorCode === 'WA_NOT_CONNECTED') {
      return res.status(503).json({
        ok: false,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
    }
    return res.status(502).json({
      ok: false,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, reqUrl);
    });
  });

  wss.on('connection', (ws, request, reqUrl) => {
    const headerToken = extractBearerToken(request.headers.authorization);
    const queryToken = reqUrl?.searchParams?.get('token') || '';
    const providedToken = headerToken || queryToken;

    if (
      !normalizedConfig.bridgeSecret ||
      !timingSafeEqualsString(providedToken, normalizedConfig.bridgeSecret)
    ) {
      ws.close(4001, 'Unauthorized');
      return;
    }

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    state.setPhoneSocket(ws);
    ws.send(
      JSON.stringify({
        type: 'connected',
        serverTime: Date.now(),
      })
    );

    ws.on('message', (raw) => {
      let payload;
      try {
        payload = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (!payload || typeof payload !== 'object') return;

      switch (payload.type) {
        case 'hello':
          state.updatePhoneInfo({
            deviceName: payload.deviceName || null,
            hasReplyAction: Boolean(payload.hasReplyAction),
            lastSender: payload.lastSender || state.getPhoneInfo().lastSender,
            lastNotificationAt: payload.lastNotificationAt || state.getPhoneInfo().lastNotificationAt,
          });
          break;
        case 'ig_reply_state':
          state.updatePhoneInfo({
            hasReplyAction: Boolean(payload.hasReplyAction),
            lastSender: payload.sender ?? state.getPhoneInfo().lastSender,
            lastNotificationAt: payload.timestamp || Date.now(),
          });
          break;
        case 'reply_ack':
          if (payload.replyId) {
            state.resolveAck(payload.replyId, {
              ok: Boolean(payload.ok),
              error: payload.error || null,
            });
          }
          break;
        case 'pong_test':
          if (payload.testId) {
            state.resolveAck(payload.testId, { ok: true, error: null });
          }
          break;
        default:
          break;
      }
    });

    ws.on('close', () => {
      state.clearPhoneSocket(ws);
    });

    ws.on('error', () => {
      state.clearPhoneSocket(ws);
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, heartbeatMs);
  heartbeatInterval.unref?.();

  async function close() {
    clearInterval(heartbeatInterval);
    state.clearAllTimers();
    if (baileysClient) {
      await baileysClient.close();
    }
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        // Ignore
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { app, server, wss, state, waClient, baileysClient, close };
}
