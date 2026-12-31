import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import WebSocket from 'ws';
import { createBridgeServer } from '../src/app.js';
import { loadConfig, getMissingEnvWarnings } from '../src/config.js';
import {
  clearSessionDir,
  exportSessionToB64,
  hasStoredSession,
  isSafeSessionFilename,
  restoreSessionFromEnv,
} from '../src/sessionStore.js';
import {
  extractTextFromBaileysMessage,
  formatPairingCode,
} from '../src/baileysClient.js';

function makeTempDir(prefix = 'igwa-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockBaileysEnv({ userId, userLid } = {}) {
  const sentMessages = [];
  const pairingRequests = [];
  let logoutCalls = 0;
  let destroyCalls = 0;
  let lastSocket = null;
  const lidMap = new Map();

  const makeSocketFn = (socketCfg) => {
    const ev = new EventEmitter();
    const sock = {
      ev,
      config: socketCfg,
      user: userId
        ? { id: userId, ...(userLid ? { lid: userLid } : {}) }
        : undefined,
      signalRepository: {
        lidMapping: {
          async getPNForLID(lid) {
            return lidMap.get(lid) || null;
          },
        },
      },
      async connect() {
        // Controlled manually in tests via ev.emit('connection.update', ...)
      },
      async sendMessage(jid, content, opts = {}) {
        const record = { jid, content, opts };
        sentMessages.push(record);
        return { key: { id: opts.messageId || `MOCK_${sentMessages.length}`, remoteJid: jid } };
      },
      async requestPairingCode(phone) {
        pairingRequests.push(phone);
        return 'AB12CD34';
      },
      async logout() {
        logoutCalls += 1;
      },
      async destroy() {
        destroyCalls += 1;
      },
      async end() {
        destroyCalls += 1;
      },
    };
    lastSocket = sock;
    return sock;
  };

  const useAuthStateFn = async () => ({
    state: { creds: { registered: false }, keys: {} },
    saveCreds: async () => {},
  });

  const qrToDataUrlFn = async (qr) => `data:image/png;base64,${Buffer.from(qr).toString('base64')}`;

  return {
    sentMessages,
    pairingRequests,
    lidMap,
    getSocket: () => lastSocket,
    getLogoutCalls: () => logoutCalls,
    getDestroyCalls: () => destroyCalls,
    options: {
      makeSocketFn,
      useAuthStateFn,
      qrToDataUrlFn,
      skipRestoreEnv: true,
      pairingQrWaitMs: 1000,
    },
  };
}

function waitForCondition(fn, timeoutMs = 2000, stepMs = 15) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error('Condition timed out'));
      }
      setTimeout(check, stepMs);
    };
    check();
  });
}

async function startTestBridge(configOverrides = {}, baileysOptions = {}) {
  const authDir = configOverrides.baileysAuthDir || makeTempDir();
  const config = loadConfig({
    PORT: '0',
    WA_MODE: 'baileys',
    BRIDGE_SECRET: 'baileys-secret-xyz',
    ALLOWED_WA_PHONE: '905551112233',
    BAILEYS_AUTH_DIR: authDir,
    REPLY_TIMEOUT_MS: '2000',
    ...configOverrides,
  });

  const bridge = createBridgeServer(config, {
    heartbeatMs: 60000,
    baileysOptions,
  });

  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const addr = bridge.server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

  return { bridge, config, authDir, baseUrl, wsUrl };
}

async function connectPhoneWs(wsUrl, secret) {
  const ws = new WebSocket(wsUrl, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return ws;
}

test('config defaults to baileys mode and only warns on Meta vars in cloud mode', () => {
  const baileysCfg = loadConfig({
    BRIDGE_SECRET: 'abc',
    ALLOWED_WA_PHONE: '905551112233',
  });
  assert.equal(baileysCfg.waMode, 'baileys');
  assert.deepEqual(getMissingEnvWarnings(baileysCfg), []);

  const cloudCfg = loadConfig({
    WA_MODE: 'cloud',
    BRIDGE_SECRET: 'abc',
    ALLOWED_WA_PHONE: '905551112233',
  });
  assert.equal(cloudCfg.waMode, 'cloud');
  assert.deepEqual(getMissingEnvWarnings(cloudCfg), [
    'WA_ACCESS_TOKEN',
    'WA_PHONE_NUMBER_ID',
    'WA_VERIFY_TOKEN',
  ]);
});

test('helpers format pairing code and unwrap/extract Baileys message text', () => {
  assert.equal(formatPairingCode('ab12-cd34'), 'AB12-CD34');
  assert.equal(formatPairingCode('xy99zz00'), 'XY99-ZZ00');
  assert.equal(
    extractTextFromBaileysMessage({
      ephemeralMessage: {
        message: { extendedTextMessage: { text: '  Merhaba  ' } },
      },
    }),
    'Merhaba'
  );
  assert.equal(
    extractTextFromBaileysMessage({
      viewOnceMessageV2: {
        message: { imageMessage: { caption: 'Bak buna' } },
      },
    }),
    'Bak buna'
  );
  assert.equal(extractTextFromBaileysMessage({ reactionMessage: { text: '✅' } }), '');
});

test('sessionStore round-trips backups, rejects path traversal, handles invalid data, and clears files', () => {
  const srcDir = makeTempDir('igwa-src-');
  const dstDir = makeTempDir('igwa-dst-');
  const badDir = makeTempDir('igwa-bad-');

  try {
    assert.equal(isSafeSessionFilename('creds.json'), true);
    assert.equal(isSafeSessionFilename('app-state-sync-key-123.json'), true);
    assert.equal(isSafeSessionFilename('../evil.json'), false);
    assert.equal(isSafeSessionFilename('sub/creds.json'), false);
    assert.equal(isSafeSessionFilename('notes.txt'), false);

    assert.equal(hasStoredSession(srcDir), false);
    assert.equal(exportSessionToB64(srcDir), null);

    fs.writeFileSync(path.join(srcDir, 'creds.json'), JSON.stringify({ me: { id: '905551112233@s.whatsapp.net' } }));
    fs.writeFileSync(path.join(srcDir, 'lid-mapping-1.json'), JSON.stringify({ ok: true }));

    const exported = exportSessionToB64(srcDir);
    assert.ok(exported);
    assert.equal(exported.fileCount, 2);
    assert.ok(exported.encodedBytes > 0);

    const restored = restoreSessionFromEnv(dstDir, exported.sessionB64);
    assert.equal(restored.restored, true);
    assert.equal(restored.fileCount, 2);
    assert.equal(hasStoredSession(dstDir), true);

    // Malicious path traversal entry inside archive must be skipped
    const evilArchive = zlib
      .gzipSync(
        Buffer.from(
          JSON.stringify({
            v: 1,
            files: {
              'creds.json': '{"ok":true}',
              '../escape.json': '{"evil":true}',
            },
          })
        )
      )
      .toString('base64');
    const evilRestore = restoreSessionFromEnv(badDir, evilArchive);
    assert.equal(evilRestore.restored, true);
    assert.equal(evilRestore.fileCount, 1);
    assert.equal(fs.existsSync(path.join(badDir, '..', 'escape.json')), false);

    // Invalid base64 must not throw
    const badRes = restoreSessionFromEnv(makeTempDir('igwa-inv-'), 'not-valid-gzip!!!');
    assert.equal(badRes.restored, false);
    assert.ok(badRes.error);

    clearSessionDir(dstDir);
    assert.equal(hasStoredSession(dstDir), false);
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

test('Self-chat mode: forwards IG immediately, prevents loops, accepts own self-chat replies, ignores chats to friends', async () => {
  const mock = createMockBaileysEnv({
    userId: '905551112233:4@s.whatsapp.net',
    userLid: '123456789@lid',
  });
  const { bridge, config, authDir, baseUrl, wsUrl } = await startTestBridge({}, mock.options);

  try {
    await waitForCondition(() => Boolean(mock.getSocket()));
    const sock = mock.getSocket();
    sock.ev.emit('connection.update', { connection: 'open' });

    const ws = await connectPhoneWs(wsUrl, config.bridgeSecret);
    const forwardedToIg = [];
    ws.on('message', (raw) => {
      const data = JSON.parse(String(raw));
      if (data.type === 'send_ig_reply') {
        forwardedToIg.push(data);
        ws.send(JSON.stringify({ type: 'reply_ack', replyId: data.replyId, ok: true }));
      }
    });

    // 1. Forward IG -> WA delivers immediately without 24h template and uses IGWA* messageId
    const fwdRes = await fetch(`${baseUrl}/api/forward-to-wa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.bridgeSecret}`,
      },
      body: JSON.stringify({ sender: 'Ayşe', text: 'Selam canım', showSenderHeader: false }),
    });
    assert.equal(fwdRes.status, 200);
    const fwdJson = await fwdRes.json();
    assert.equal(fwdJson.ok, true);
    assert.equal(fwdJson.queuedForWindow, false);
    assert.match(fwdJson.messageId, /^IGWA[0-9A-F]{20}$/);
    assert.equal(mock.sentMessages[0].jid, '905551112233@s.whatsapp.net');
    assert.equal(mock.sentMessages[0].content.text, 'Selam canım');

    // 2. Echoed bridge message (same ID) must NOT loop back to Instagram
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: fwdJson.messageId,
            remoteJid: '905551112233@s.whatsapp.net',
            fromMe: true,
          },
          message: { conversation: 'Selam canım' },
        },
      ],
    });

    // 3. Fast echo with different ID but same text within TTL must NOT loop back
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'ECHO_DIFF_ID',
            remoteJid: '905551112233@s.whatsapp.net',
            fromMe: true,
          },
          message: { conversation: 'Selam canım' },
        },
      ],
    });

    // 4. CRITICAL safety check: fromMe message sent to a friend MUST be ignored
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'MSG_TO_FRIEND',
            remoteJid: '905559998877@s.whatsapp.net',
            fromMe: true,
          },
          message: { conversation: 'Kanka buluşalım mı?' },
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(forwardedToIg.length, 0);

    // 5. User's own reply in self-chat (phone JID) forwards to IG and reacts ✅
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'SELF_REPLY_1',
            remoteJid: '905551112233@s.whatsapp.net',
            fromMe: true,
          },
          message: { conversation: 'İyiyim, sen nasılsın?' },
        },
      ],
    });

    await waitForCondition(() => forwardedToIg.length === 1 && mock.sentMessages.length === 2);
    assert.equal(forwardedToIg[0].text, 'İyiyim, sen nasılsın?');
    assert.equal(mock.sentMessages[1].content.react.text, '✅');
    assert.equal(mock.sentMessages[1].content.react.key.id, 'SELF_REPLY_1');

    // 6. User's own reply in self-chat addressed via @lid also works
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'SELF_REPLY_LID',
            remoteJid: '123456789@lid',
            fromMe: true,
          },
          message: { conversation: 'LID testi' },
        },
      ],
    });

    await waitForCondition(() => forwardedToIg.length === 2 && mock.sentMessages.length === 3);
    assert.equal(forwardedToIg[1].text, 'LID testi');
    assert.equal(mock.sentMessages[2].content.react.key.id, 'SELF_REPLY_LID');

    ws.close();
  } finally {
    await bridge.close();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test('Separate bot number mode: ignores fromMe and append history, resolves @lid via senderPn/lidMapping, blocks unauthorized', async () => {
  const mock = createMockBaileysEnv({
    userId: '905550000000:1@s.whatsapp.net',
  });
  mock.lidMap.set('888777666@lid', '905551112233@s.whatsapp.net');

  const { bridge, config, authDir, wsUrl } = await startTestBridge({}, mock.options);

  try {
    await waitForCondition(() => Boolean(mock.getSocket()));
    const sock = mock.getSocket();
    sock.ev.emit('connection.update', { connection: 'open' });

    const ws = await connectPhoneWs(wsUrl, config.bridgeSecret);
    const forwardedToIg = [];
    ws.on('message', (raw) => {
      const data = JSON.parse(String(raw));
      if (data.type === 'send_ig_reply') {
        forwardedToIg.push(data);
        ws.send(JSON.stringify({ type: 'reply_ack', replyId: data.replyId, ok: true }));
      }
    });

    // Ignored: history append
    sock.ev.emit('messages.upsert', {
      type: 'append',
      messages: [
        {
          key: { id: 'HIST_1', remoteJid: '905551112233@s.whatsapp.net', fromMe: false },
          message: { conversation: 'Eski mesaj' },
        },
      ],
    });

    // Ignored: fromMe in separate bot mode
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'BOT_SELF_1', remoteJid: '905551112233@s.whatsapp.net', fromMe: true },
          message: { conversation: 'Bot kendi yazdı' },
        },
      ],
    });

    // Ignored: unauthorized sender
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'UNAUTH_1', remoteJid: '905558887766@s.whatsapp.net', fromMe: false },
          message: { conversation: 'Yetkisiz' },
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(forwardedToIg.length, 0);

    // Accepted: @lid with senderPn
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'LID_SENDER_PN',
            remoteJid: '444555666@lid',
            senderPn: '905551112233@s.whatsapp.net',
            fromMe: false,
          },
          message: { conversation: 'senderPn ile geldi' },
        },
      ],
    });

    await waitForCondition(() => forwardedToIg.length === 1);
    assert.equal(forwardedToIg[0].text, 'senderPn ile geldi');

    // Accepted: @lid resolved through lidMapping fallback
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'LID_MAPPED',
            remoteJid: '888777666@lid',
            fromMe: false,
          },
          message: { conversation: 'lidMapping ile geldi' },
        },
      ],
    });

    await waitForCondition(() => forwardedToIg.length === 2);
    assert.equal(forwardedToIg[1].text, 'lidMapping ile geldi');

    ws.close();
  } finally {
    await bridge.close();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});

test('Pairing dashboard and /api/wa/* control routes enforce auth and work end-to-end', async () => {
  const mock = createMockBaileysEnv({
    userId: '905551112233:2@s.whatsapp.net',
  });
  const { bridge, config, authDir, baseUrl } = await startTestBridge({}, mock.options);

  try {
    // 1. GET /pair returns Turkish HTML with dark mode support and no leaked secret
    const pageRes = await fetch(`${baseUrl}/pair`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /<html lang="tr">/);
    assert.match(html, /color-scheme:\s*light dark/);
    assert.equal(html.includes(config.bridgeSecret), false);

    // 2. Unauthenticated control routes return 401
    for (const [method, route] of [
      ['GET', '/api/wa/status'],
      ['POST', '/api/wa/pair-code'],
      ['POST', '/api/wa/reconnect'],
      ['GET', '/api/wa/session-export'],
      ['POST', '/api/wa/logout'],
    ]) {
      const res = await fetch(`${baseUrl}${route}`, { method });
      assert.equal(res.status, 401, `${method} ${route} should require auth`);
    }

    // 3. Emit QR so pairing code succeeds and status reflects QR
    await waitForCondition(() => Boolean(mock.getSocket()));
    const sock = mock.getSocket();
    sock.ev.emit('connection.update', { qr: 'fake-qr-payload' });
    await waitForCondition(() => bridge.baileysClient.getStatus().hasQr);

    // 4. Forwarding while disconnected returns 503 WA_NOT_CONNECTED
    const offRes = await fetch(`${baseUrl}/api/forward-to-wa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.bridgeSecret}`,
      },
      body: JSON.stringify({ sender: 'Test', text: 'Deneme' }),
    });
    assert.equal(offRes.status, 503);
    const offJson = await offRes.json();
    assert.equal(offJson.errorCode, 'WA_NOT_CONNECTED');

    // 5. Request 8-char pairing code formatted XXXX-XXXX
    const pairRes = await fetch(`${baseUrl}/api/wa/pair-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.bridgeSecret}`,
      },
      body: JSON.stringify({ phone: '+90 555 111 22 33' }),
    });
    assert.equal(pairRes.status, 200);
    const pairJson = await pairRes.json();
    assert.equal(pairJson.ok, true);
    assert.equal(pairJson.code, 'AB12-CD34');
    assert.equal(pairJson.phone, '905551112233');
    assert.deepEqual(mock.pairingRequests, ['905551112233']);

    // 6. Export session works once creds.json exists
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ ok: true }));
    const exportRes = await fetch(`${baseUrl}/api/wa/session-export`, {
      headers: { Authorization: `Bearer ${config.bridgeSecret}` },
    });
    assert.equal(exportRes.status, 200);
    const exportJson = await exportRes.json();
    assert.equal(exportJson.ok, true);
    assert.ok(exportJson.sessionB64);

    // 7. Mark connected, then logout clears session and calls sock.logout()
    sock.ev.emit('connection.update', { connection: 'open' });
    const logoutRes = await fetch(`${baseUrl}/api/wa/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.bridgeSecret}` },
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(mock.getLogoutCalls(), 1);
    assert.equal(hasStoredSession(authDir), false);
    assert.equal(bridge.baileysClient.getStatus().status, 'logged_out');
  } finally {
    await bridge.close();
    fs.rmSync(authDir, { recursive: true, force: true });
  }
});
