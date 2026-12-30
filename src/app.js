import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';
import { normalizePhone } from './config.js';
import { createWaClient } from './waClient.js';
import { createBridgeState } from './bridgeState.js';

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

function buildStatusText(state) {
  const connected = state.isPhoneConnected();
  const info = state.getPhoneInfo();
  const queueLen = state.getQueueLength();
  const lastAt = info.lastNotificationAt
    ? new Date(info.lastNotificationAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })
    : 'henüz yok';
  return [
    '📊 *IG ↔ WA Köprü Durumu*',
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
 * @param {{ fetchFn?: typeof globalThis.fetch, heartbeatMs?: number }} [options]
 */
export function createBridgeServer(config, options = {}) {
  const fetchFn = options.fetchFn || globalThis.fetch;
  const heartbeatMs = options.heartbeatMs ?? 25000;
  const waClient = createWaClient(config, fetchFn);
  const state = createBridgeState();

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
    if (!config.bridgeSecret) {
      return res.status(503).json({ ok: false, error: 'BRIDGE_SECRET sunucuda tanımlı değil.' });
    }
    const token = extractBearerToken(req.headers.authorization);
    if (!token || !timingSafeEqualsString(token, config.bridgeSecret)) {
      return res.status(401).json({ ok: false, error: 'Yetkisiz istek (geçersiz BRIDGE_SECRET).' });
    }
    next();
  }

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      phoneConnected: state.isPhoneConnected(),
      phoneInfo: state.getPhoneInfo(),
      queuedInbound: state.getQueueLength(),
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (
      mode === 'subscribe' &&
      config.waVerifyToken &&
      typeof token === 'string' &&
      timingSafeEqualsString(token, config.waVerifyToken)
    ) {
      return res.status(200).send(String(challenge ?? ''));
    }
    return res.sendStatus(403);
  });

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
    if (!config.allowedWaPhone || senderPhone !== config.allowedWaPhone) {
      console.warn(`[webhook] İzin verilmeyen numaradan mesaj yoksayıldı: ${senderPhone}`);
      return;
    }

    const to = config.allowedWaPhone;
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
        await waClient.sendText(to, buildStatusText(state));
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
        const ackPromise = state.waitForAck(testId, Math.min(config.replyTimeoutMs, 6000));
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
        await waClient.sendText(to, '✅ 24 saatlik mesaj penceresi açık. Bekleyen mesaj yok.');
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
    const ackPromise = state.waitForAck(replyId, config.replyTimeoutMs);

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

  app.post('/webhook', (req, res) => {
    if (config.metaAppSecret) {
      const signature = req.headers['x-hub-signature-256'];
      if (!verifyMetaSignature(req.rawBody, signature, config.metaAppSecret)) {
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
    if (!config.allowedWaPhone) {
      return res.status(500).json({ ok: false, error: 'ALLOWED_WA_PHONE sunucuda tanımlı değil.' });
    }

    const { sender, text, mediaType, showSenderHeader, timestamp } = req.body || {};
    const formatted = formatInboundMessage({
      sender,
      text,
      mediaType,
      showSenderHeader: Boolean(showSenderHeader),
    });

    const result = await waClient.sendText(config.allowedWaPhone, formatted);
    if (result.ok) {
      return res.json({ ok: true, messageId: result.messageId, queuedForWindow: false });
    }

    if (result.errorCode === 131047) {
      state.enqueueInbound({
        sender: sender || 'Instagram',
        formatted,
        timestamp: timestamp || Date.now(),
      });
      const templateResult = await waClient.sendFallbackTemplate(config.allowedWaPhone, formatted);
      return res.json({
        ok: true,
        queuedForWindow: true,
        templateSent: templateResult.ok,
        templateError: templateResult.ok ? null : templateResult.errorMessage,
      });
    }

    return res.status(502).json({
      ok: false,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    });
  });

  app.post('/api/test-wa', requireBridgeAuth, async (_req, res) => {
    if (!config.allowedWaPhone) {
      return res.status(500).json({ ok: false, error: 'ALLOWED_WA_PHONE sunucuda tanımlı değil.' });
    }

    const result = await waClient.sendText(
      config.allowedWaPhone,
      '✅ IG-WhatsApp Köprü testi başarılı! Bu sohbete cevap yazarak çift yönlü bağlantıyı test edebilirsin.'
    );
    if (result.ok) {
      return res.json({ ok: true, messageId: result.messageId });
    }
    if (result.errorCode === 131047) {
      const tpl = await waClient.sendFallbackTemplate(
        config.allowedWaPhone,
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

    if (!config.bridgeSecret || !timingSafeEqualsString(providedToken, config.bridgeSecret)) {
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

  return { app, server, wss, state, close };
}
