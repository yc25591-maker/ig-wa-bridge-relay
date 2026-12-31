import crypto from 'node:crypto';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { normalizePhone } from './config.js';
import {
  clearSessionDir,
  exportSessionToB64,
  hasStoredSession,
  restoreSessionFromEnv,
} from './sessionStore.js';

const MAX_TRACKED_SENT_IDS = 1000;
const MAX_TRACKED_KEYS = 500;
const RECENT_BODY_TTL_MS = 5000;
const PAIRING_QR_WAIT_MS = 15000;

function safeNormalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  try {
    return jidNormalizedUser(jid);
  } catch {
    return jid.trim();
  }
}

function getJidUserPart(jid) {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0];
}

function isPhoneJid(jid) {
  return (
    typeof jid === 'string' &&
    (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@c.us'))
  );
}

function isLidJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@lid');
}

function isGroupJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@g.us');
}

function toTargetJid(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return safeNormalizeJid(trimmed);
  const digits = normalizePhone(trimmed);
  return digits ? `${digits}@s.whatsapp.net` : '';
}

function unwrapBaileysMessage(rawMessage) {
  let msg = rawMessage;
  for (let i = 0; i < 6; i += 1) {
    if (!msg || typeof msg !== 'object') return null;
    if (msg.ephemeralMessage?.message) {
      msg = msg.ephemeralMessage.message;
    } else if (msg.viewOnceMessage?.message) {
      msg = msg.viewOnceMessage.message;
    } else if (msg.viewOnceMessageV2?.message) {
      msg = msg.viewOnceMessageV2.message;
    } else if (msg.viewOnceMessageV2Extension?.message) {
      msg = msg.viewOnceMessageV2Extension.message;
    } else if (msg.documentWithCaptionMessage?.message) {
      msg = msg.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return msg || null;
}

function isIgnoredProtocolContent(content) {
  if (!content || typeof content !== 'object') return true;
  const keys = Object.keys(content).filter((k) => k !== 'messageContextInfo');
  if (keys.length === 0) return true;
  if (
    content.reactionMessage ||
    content.protocolMessage ||
    content.senderKeyDistributionMessage
  ) {
    const nonMetaKeys = keys.filter(
      (k) =>
        k !== 'reactionMessage' &&
        k !== 'protocolMessage' &&
        k !== 'senderKeyDistributionMessage'
    );
    return nonMetaKeys.length === 0;
  }
  return false;
}

/**
 * Extracts plain text or caption from a Baileys WAMessage content object.
 * @param {any} rawMessage
 * @returns {string}
 */
export function extractTextFromBaileysMessage(rawMessage) {
  const content = unwrapBaileysMessage(rawMessage);
  if (!content) return '';
  if (typeof content.conversation === 'string') return content.conversation.trim();
  if (typeof content.extendedTextMessage?.text === 'string') {
    return content.extendedTextMessage.text.trim();
  }
  if (typeof content.imageMessage?.caption === 'string') {
    return content.imageMessage.caption.trim();
  }
  if (typeof content.videoMessage?.caption === 'string') {
    return content.videoMessage.caption.trim();
  }
  if (typeof content.documentMessage?.caption === 'string') {
    return content.documentMessage.caption.trim();
  }
  return '';
}

/**
 * Formats an 8-character Baileys pairing code as XXXX-XXXX.
 * @param {string} rawCode
 * @returns {string}
 */
export function formatPairingCode(rawCode) {
  const clean = String(rawCode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

/**
 * Creates an unlimited WhatsApp Web client powered by Baileys v7.
 * Implements the same sendText / sendReaction / sendFallbackTemplate interface as waClient.
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {object} [options]
 */
export function createBaileysClient(config, options = {}) {
  const makeSocketFn = options.makeSocketFn || makeWASocket;
  const useAuthStateFn = options.useAuthStateFn || useMultiFileAuthState;
  const qrToDataUrlFn =
    options.qrToDataUrlFn ||
    ((qr) => QRCode.toDataURL(qr, { width: 320, margin: 2 }));
  const onIncomingMessage = options.onIncomingMessage || (async () => {});
  const logger = options.logger || pino({ level: 'silent' });
  const skipRestoreEnv = Boolean(options.skipRestoreEnv);
  const pairingQrWaitMs = options.pairingQrWaitMs ?? PAIRING_QR_WAIT_MS;

  /** @type {any} */
  let sock = null;
  let currentAuthState = null;
  let isStarting = false;
  let isClosing = false;
  let status = 'idle'; // idle | connecting | qr | open | reconnecting | logged_out | error
  let latestQr = null;
  let latestQrDataUrl = null;
  let pairingCode = null;
  let pairingPhone = null;
  let pairingRequestedAt = null;
  let connectedPhone = null;
  let connectedLid = null;
  let lastError = null;
  let sessionRestoredFromEnv = false;

  /** @type {Set<string>} */
  const sentByBridgeIds = new Set();
  /** @type {string[]} */
  const sentIdOrder = [];
  /** @type {Array<{ body: string, expiresAt: number }>} */
  const recentSentBodies = [];
  /** @type {Map<string, any>} */
  const keyByMessageId = new Map();
  /** @type {string[]} */
  const keyOrder = [];
  /** @type {Map<string, string>} */
  const lidToPhone = new Map();
  /** @type {Array<{ resolve: (qr: string | null) => void, timer: NodeJS.Timeout }>} */
  const qrWaiters = [];

  function trackSentId(id) {
    if (!id) return;
    if (sentByBridgeIds.has(id)) return;
    sentByBridgeIds.add(id);
    sentIdOrder.push(id);
    if (sentIdOrder.length > MAX_TRACKED_SENT_IDS) {
      const evicted = sentIdOrder.shift();
      if (evicted) sentByBridgeIds.delete(evicted);
    }
  }

  function trackSentBody(body) {
    const now = Date.now();
    pruneExpiredBodies(now);
    const normalized = String(body || '').trim();
    if (!normalized) return;
    const entry = { body: normalized, expiresAt: now + RECENT_BODY_TTL_MS };
    recentSentBodies.push(entry);
    return entry;
  }

  function removeSentBody(entry) {
    if (!entry) return;
    const idx = recentSentBodies.indexOf(entry);
    if (idx !== -1) recentSentBodies.splice(idx, 1);
  }

  function pruneExpiredBodies(now = Date.now()) {
    while (recentSentBodies.length > 0 && recentSentBodies[0].expiresAt <= now) {
      recentSentBodies.shift();
    }
  }

  function consumeMatchingSentBody(text) {
    const now = Date.now();
    pruneExpiredBodies(now);
    const normalized = String(text || '').trim();
    if (!normalized) return false;
    const idx = recentSentBodies.findIndex((item) => item.body === normalized);
    if (idx === -1) return false;
    recentSentBodies.splice(idx, 1);
    return true;
  }

  function storeMessageKey(messageId, key) {
    if (!messageId || !key) return;
    if (!keyByMessageId.has(messageId)) {
      keyOrder.push(messageId);
      if (keyOrder.length > MAX_TRACKED_KEYS) {
        const evicted = keyOrder.shift();
        if (evicted) keyByMessageId.delete(evicted);
      }
    }
    keyByMessageId.set(messageId, key);
  }

  function recordLidPhonePair(lidCandidate, phoneCandidate) {
    if (!isLidJid(lidCandidate) || !isPhoneJid(phoneCandidate)) return;
    const phoneDigits = normalizePhone(getJidUserPart(phoneCandidate));
    if (!phoneDigits) return;
    lidToPhone.set(safeNormalizeJid(lidCandidate), phoneDigits);
  }

  function resolveQrWaiters(qrValue) {
    while (qrWaiters.length > 0) {
      const waiter = qrWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(qrValue);
    }
  }

  function waitForQrReady(timeoutMs = pairingQrWaitMs) {
    if (latestQr) return Promise.resolve(latestQr);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = qrWaiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) qrWaiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      qrWaiters.push({ resolve, timer });
    });
  }

  async function resolvePhoneForJid(jid, altJid, activeSock) {
    if (isPhoneJid(jid)) {
      return normalizePhone(getJidUserPart(jid));
    }
    if (isPhoneJid(altJid)) {
      return normalizePhone(getJidUserPart(altJid));
    }
    if (isLidJid(jid)) {
      const normalizedLid = safeNormalizeJid(jid);
      if (lidToPhone.has(normalizedLid)) {
        return lidToPhone.get(normalizedLid);
      }
      if (connectedLid && getJidUserPart(normalizedLid) === connectedLid && connectedPhone) {
        return connectedPhone;
      }
      try {
        const mapped = await activeSock?.signalRepository?.lidMapping?.getPNForLID?.(
          normalizedLid
        );
        if (mapped) {
          const digits = normalizePhone(getJidUserPart(mapped));
          if (digits) {
            lidToPhone.set(normalizedLid, digits);
            return digits;
          }
        }
      } catch {
        // Ignore LID lookup failures
      }
    }
    return '';
  }

  async function handleUpsert(event, activeSock) {
    if (!event || event.type !== 'notify' || !Array.isArray(event.messages)) {
      return;
    }

    for (const msg of event.messages) {
      try {
        await processSingleMessage(msg, activeSock);
      } catch (err) {
        console.error('[baileys] Gelen mesaj işleme hatası:', err);
      }
    }
  }

  async function processSingleMessage(msg, activeSock) {
    const key = msg?.key;
    if (!key || !key.id) return;

    const remoteJid = safeNormalizeJid(key.remoteJid);
    if (!remoteJid || remoteJid === 'status@broadcast') return;

    const content = unwrapBaileysMessage(msg.message);
    if (isIgnoredProtocolContent(content)) return;

    // Track LID <-> Phone mappings reported by Baileys v7
    recordLidPhonePair(key.remoteJid, key.remoteJidAlt);
    recordLidPhonePair(key.remoteJid, key.senderPn);
    recordLidPhonePair(key.participant, key.participantPn);
    recordLidPhonePair(key.participant, key.senderPn);
    if (isLidJid(key.participant) && isPhoneJid(key.participantAlt)) {
      recordLidPhonePair(key.participant, key.participantAlt);
    }

    // Drop exact ID echoes from bridge sends
    if (sentByBridgeIds.has(key.id)) return;

    const text = extractTextFromBaileysMessage(content);

    // Drop fast self-chat echoes whose text matches a recent bridge send
    if (key.fromMe && text && consumeMatchingSentBody(text)) {
      return;
    }

    const myPhone = connectedPhone || normalizePhone(getJidUserPart(activeSock?.user?.id));
    const myLid = connectedLid || getJidUserPart(activeSock?.user?.lid);
    const allowedPhone = config.allowedWaPhone;

    const targetOverride = config.waTargetJid ? toTargetJid(config.waTargetJid) : '';
    let authorized = false;

    if (targetOverride) {
      const remoteAltNorm = safeNormalizeJid(key.remoteJidAlt);
      let matchesTarget =
        remoteJid === targetOverride ||
        (remoteAltNorm && remoteAltNorm === targetOverride);

      if (!matchesTarget && isPhoneJid(targetOverride) && isLidJid(remoteJid)) {
        const remotePhone = await resolvePhoneForJid(remoteJid, key.remoteJidAlt, activeSock);
        if (remotePhone && remotePhone === normalizePhone(getJidUserPart(targetOverride))) {
          matchesTarget = true;
        }
      }

      if (!matchesTarget) return;

      if (key.fromMe) {
        authorized = true;
      } else {
        const senderPhone = await resolvePhoneForJid(
          key.participant || key.remoteJid,
          key.senderPn || key.participantPn || key.participantAlt || key.remoteJidAlt,
          activeSock
        );
        authorized = Boolean(allowedPhone && senderPhone === allowedPhone);
      }
    } else {
      // Never forward arbitrary group chats unless WA_TARGET_JID explicitly selects one
      if (isGroupJid(remoteJid)) return;

      const isSelfMode = Boolean(myPhone && allowedPhone && myPhone === allowedPhone);

      if (isSelfMode) {
        // CRITICAL: In self-chat mode, ONLY accept fromMe messages in our own self-chat!
        // Otherwise messages sent to friends would get forwarded to Instagram.
        if (!key.fromMe) return;

        const remoteAlt = key.remoteJidAlt;
        const remoteUser = getJidUserPart(remoteJid);
        let isOwnSelfChat = false;

        if (isPhoneJid(remoteJid) && normalizePhone(remoteUser) === myPhone) {
          isOwnSelfChat = true;
        } else if (isPhoneJid(remoteAlt) && normalizePhone(getJidUserPart(remoteAlt)) === myPhone) {
          isOwnSelfChat = true;
        } else if (isLidJid(remoteJid)) {
          if (myLid && remoteUser === myLid) {
            isOwnSelfChat = true;
          } else {
            const resolvedRemotePhone = await resolvePhoneForJid(
              remoteJid,
              remoteAlt || key.senderPn,
              activeSock
            );
            if (resolvedRemotePhone === myPhone) {
              isOwnSelfChat = true;
            }
          }
        }

        authorized = isOwnSelfChat;
      } else {
        // Separate bot number mode: ignore our own outbound echoes; accept only allowedWaPhone
        if (key.fromMe) return;
        const senderPhone = await resolvePhoneForJid(
          remoteJid,
          key.senderPn || key.remoteJidAlt || key.participantPn,
          activeSock
        );
        authorized = Boolean(allowedPhone && senderPhone === allowedPhone);
      }
    }

    if (!authorized) return;

    storeMessageKey(key.id, key);

    await onIncomingMessage({
      id: key.id,
      from: allowedPhone,
      type: text ? 'text' : 'media',
      text: text ? { body: text } : undefined,
    });
  }

  async function destroyCurrentSocket() {
    const previous = sock;
    sock = null;
    resolveQrWaiters(null);
    if (!previous) return;
    try {
      if (typeof previous.destroy === 'function') {
        await previous.destroy();
      } else if (typeof previous.end === 'function') {
        await previous.end(undefined);
      }
    } catch {
      // Ignore socket teardown errors
    }
  }

  async function start() {
    if (isClosing || isStarting) return;
    if (sock && (status === 'open' || status === 'connecting' || status === 'qr')) {
      return;
    }

    isStarting = true;
    lastError = null;
    status = 'connecting';

    try {
      if (!skipRestoreEnv) {
        const restored = restoreSessionFromEnv(config.baileysAuthDir, config.waSessionB64);
        if (restored.restored) {
          sessionRestoredFromEnv = true;
          console.log(`[baileys] Oturum WA_SESSION_B64 yedeğinden geri yüklendi (${restored.fileCount} dosya).`);
        }
      }

      const authResult = await useAuthStateFn(config.baileysAuthDir);
      currentAuthState = authResult.state;
      const saveCreds = authResult.saveCreds;

      const activeSock = makeSocketFn({
        auth: currentAuthState,
        logger,
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        autoConnect: false,
      });

      sock = activeSock;

      activeSock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (err) {
          console.error('[baileys] Oturum anahtarları kaydedilemedi:', err);
        }
      });

      activeSock.ev.on('connection.update', async (update) => {
        if (sock !== activeSock) return;

        if (update.qr) {
          latestQr = update.qr;
          status = 'qr';
          lastError = null;
          try {
            latestQrDataUrl = await qrToDataUrlFn(update.qr);
          } catch (err) {
            console.error('[baileys] QR oluşturma hatası:', err);
            latestQrDataUrl = null;
          }
          resolveQrWaiters(update.qr);
        }

        if (update.connection === 'open') {
          status = 'open';
          latestQr = null;
          latestQrDataUrl = null;
          pairingCode = null;
          pairingPhone = null;
          pairingRequestedAt = null;
          lastError = null;
          connectedPhone = normalizePhone(getJidUserPart(activeSock.user?.id)) || null;
          connectedLid = getJidUserPart(activeSock.user?.lid) || null;
          resolveQrWaiters(null);
          console.log(`[baileys] WhatsApp Web bağlandı: ${connectedPhone || 'bilinmiyor'}`);
        }

        if (update.connection === 'close') {
          if (isClosing) {
            status = 'idle';
            return;
          }

          const statusCode = update.lastDisconnect?.error?.output?.statusCode;
          const isRegistered = Boolean(
            currentAuthState?.creds?.registered || currentAuthState?.creds?.me
          );

          if (statusCode === DisconnectReason.loggedOut) {
            clearSessionDir(config.baileysAuthDir);
            status = 'logged_out';
            connectedPhone = null;
            connectedLid = null;
            latestQr = null;
            latestQrDataUrl = null;
            pairingCode = null;
            lastError =
              'WhatsApp oturumundan çıkış yapıldı. /pair sayfasından yeniden bağlayın.';
            resolveQrWaiters(null);
            return;
          }

          if (statusCode === DisconnectReason.connectionReplaced) {
            status = 'error';
            latestQr = null;
            latestQrDataUrl = null;
            lastError = 'Oturum başka bir cihaz/örnek tarafından devralındı (440).';
            resolveQrWaiters(null);
            return;
          }

          if (statusCode === DisconnectReason.forbidden) {
            status = 'error';
            latestQr = null;
            latestQrDataUrl = null;
            lastError = 'WhatsApp bağlantıyı reddetti (403).';
            resolveQrWaiters(null);
            return;
          }

          if (statusCode === DisconnectReason.restartRequired) {
            status = 'connecting';
            lastError = null;
            return;
          }

          if (!isRegistered) {
            status = 'idle';
            latestQr = null;
            latestQrDataUrl = null;
            pairingCode = null;
            lastError =
              'QR/eşleştirme süresi doldu. Yeni kod almak için Yenile butonuna basın.';
            resolveQrWaiters(null);
            return;
          }

          status = 'reconnecting';
        }
      });

      activeSock.ev.on('messages.upsert', (event) => {
        if (sock !== activeSock) return;
        Promise.resolve(handleUpsert(event, activeSock)).catch((err) => {
          console.error('[baileys] messages.upsert hatası:', err);
        });
      });

      if (typeof activeSock.connect === 'function') {
        Promise.resolve(activeSock.connect()).catch((err) => {
          if (sock !== activeSock || isClosing) return;
          if (status === 'connecting' || status === 'reconnecting') {
            status = 'idle';
            lastError = err instanceof Error ? err.message : String(err);
          }
          resolveQrWaiters(null);
        });
      }
    } catch (err) {
      status = 'error';
      lastError = err instanceof Error ? err.message : String(err);
      console.error('[baileys] Başlatma hatası:', err);
    } finally {
      isStarting = false;
    }
  }

  async function reconnect() {
    isClosing = false;
    latestQr = null;
    latestQrDataUrl = null;
    pairingCode = null;
    pairingPhone = null;
    pairingRequestedAt = null;
    lastError = null;
    await destroyCurrentSocket();
    await start();
    return getStatus();
  }

  async function requestPairingCode(phoneInput) {
    const digits = normalizePhone(phoneInput || config.allowedWaPhone);
    if (!/^\d{8,15}$/.test(digits)) {
      return {
        ok: false,
        error: 'Geçerli bir ülke kodlu telefon numarası girin (örn: 905551112233).',
      };
    }

    if (status === 'open') {
      return {
        ok: false,
        error: 'WhatsApp zaten bağlı. Başka numara için önce oturumu kapatın.',
      };
    }

    if (!sock || status === 'idle' || status === 'logged_out' || status === 'error') {
      await start();
    }

    const activeSock = sock;
    if (!activeSock || typeof activeSock.requestPairingCode !== 'function') {
      return {
        ok: false,
        error: 'WhatsApp eşleştirme bağlantısı başlatılamadı.',
      };
    }

    const qrReady = await waitForQrReady(pairingQrWaitMs);
    if (!qrReady && status !== 'qr') {
      return {
        ok: false,
        error:
          'WhatsApp sunucusundan eşleştirme oturumu alınamadı. "Yenile / Yeni Kod" butonuna basıp tekrar deneyin.',
      };
    }

    try {
      const rawCode = await activeSock.requestPairingCode(digits);
      const formatted = formatPairingCode(rawCode);
      pairingCode = formatted;
      pairingPhone = digits;
      pairingRequestedAt = new Date().toISOString();
      lastError = null;
      return {
        ok: true,
        code: formatted,
        rawCode: String(rawCode || '').toUpperCase(),
        phone: digits,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      lastError = `Eşleştirme kodu alınamadı: ${message}`;
      return {
        ok: false,
        error: lastError,
      };
    }
  }

  async function logout() {
    const previous = sock;
    if (previous && status === 'open' && typeof previous.logout === 'function') {
      try {
        await previous.logout();
      } catch {
        // Proceed with local cleanup even if remote logout fails
      }
    }
    await destroyCurrentSocket();
    clearSessionDir(config.baileysAuthDir);
    currentAuthState = null;
    connectedPhone = null;
    connectedLid = null;
    latestQr = null;
    latestQrDataUrl = null;
    pairingCode = null;
    pairingPhone = null;
    pairingRequestedAt = null;
    lastError = null;
    sessionRestoredFromEnv = false;
    status = 'logged_out';
    return { ok: true };
  }

  async function close() {
    isClosing = true;
    await destroyCurrentSocket();
  }

  async function sendText(to, body) {
    if (!sock || status !== 'open') {
      return {
        ok: false,
        status: 503,
        errorCode: 'WA_NOT_CONNECTED',
        errorMessage:
          'WhatsApp Web bağlı değil. /pair sayfasından QR kod veya 8 haneli kod ile bağlayın.',
        messageId: null,
      };
    }

    const targetJid = config.waTargetJid
      ? toTargetJid(config.waTargetJid)
      : toTargetJid(to || config.allowedWaPhone);
    if (!targetJid) {
      return {
        ok: false,
        status: 400,
        errorCode: 'MISSING_TARGET_JID',
        errorMessage: 'Hedef WhatsApp numarası (ALLOWED_WA_PHONE) tanımlı değil.',
        messageId: null,
      };
    }

    const safeBody = String(body ?? '').slice(0, 4096);
    const messageId = 'IGWA' + crypto.randomBytes(10).toString('hex').toUpperCase();
    trackSentId(messageId);
    const bodyEntry = trackSentBody(safeBody);

    try {
      const sent = await sock.sendMessage(targetJid, { text: safeBody }, { messageId });
      if (sent?.key?.id) {
        trackSentId(sent.key.id);
      }
      return {
        ok: true,
        status: 200,
        errorCode: null,
        errorMessage: null,
        messageId: sent?.key?.id || messageId,
      };
    } catch (err) {
      removeSentBody(bodyEntry);
      return {
        ok: false,
        status: 502,
        errorCode: 'BAILEYS_SEND_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
        messageId: null,
      };
    }
  }

  async function sendReaction(_to, messageId, emoji) {
    if (!messageId) {
      return {
        ok: false,
        status: 400,
        errorCode: 'MISSING_MESSAGE_ID',
        errorMessage: 'Missing messageId',
        messageId: null,
      };
    }
    if (!sock || status !== 'open') {
      return {
        ok: false,
        status: 503,
        errorCode: 'WA_NOT_CONNECTED',
        errorMessage: 'WhatsApp Web bağlı değil.',
        messageId: null,
      };
    }
    const storedKey = keyByMessageId.get(messageId);
    if (!storedKey) {
      return {
        ok: false,
        status: 404,
        errorCode: 'MESSAGE_KEY_NOT_FOUND',
        errorMessage: 'Tepki eklenecek mesaj anahtarı bulunamadı.',
        messageId: null,
      };
    }

    const reactId = 'IGWA' + crypto.randomBytes(10).toString('hex').toUpperCase();
    trackSentId(reactId);

    try {
      const sent = await sock.sendMessage(
        storedKey.remoteJid,
        { react: { text: String(emoji ?? ''), key: storedKey } },
        { messageId: reactId }
      );
      if (sent?.key?.id) {
        trackSentId(sent.key.id);
      }
      return {
        ok: true,
        status: 200,
        errorCode: null,
        errorMessage: null,
        messageId: sent?.key?.id || reactId,
      };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        errorCode: 'BAILEYS_REACT_ERROR',
        errorMessage: err instanceof Error ? err.message : String(err),
        messageId: null,
      };
    }
  }

  async function sendFallbackTemplate(to, previewText = '') {
    return sendText(to, previewText);
  }

  function exportSession() {
    return exportSessionToB64(config.baileysAuthDir);
  }

  function getStatus() {
    return {
      mode: 'baileys',
      status,
      connected: status === 'open',
      connectedPhone,
      hasQr: Boolean(latestQrDataUrl),
      qrDataUrl: status === 'open' ? null : latestQrDataUrl,
      pairingCode: status === 'open' ? null : pairingCode,
      pairingPhone: status === 'open' ? null : pairingPhone,
      pairingRequestedAt: status === 'open' ? null : pairingRequestedAt,
      hasStoredSession: hasStoredSession(config.baileysAuthDir),
      sessionRestoredFromEnv,
      hasTargetOverride: Boolean(config.waTargetJid),
      lastError,
    };
  }

  return {
    start,
    close,
    reconnect,
    logout,
    requestPairingCode,
    exportSession,
    getStatus,
    sendText,
    sendReaction,
    sendFallbackTemplate,
  };
}
