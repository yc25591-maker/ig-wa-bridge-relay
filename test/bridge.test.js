import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test, beforeEach, afterEach } from 'node:test';
import WebSocket from 'ws';
import { createBridgeServer } from '../src/app.js';

const BASE_CONFIG = {
  port: 0,
  waMode: 'cloud',
  bridgeSecret: 'super-secret-bridge-key',
  waAccessToken: 'test-wa-token',
  waPhoneNumberId: '111222333',
  waVerifyToken: 'verify-me-123',
  metaAppSecret: 'meta-app-secret-xyz',
  allowedWaPhone: '905551112233',
  waGraphVersion: 'v21.0',
  waFallbackTemplate: 'hello_world',
  waFallbackTemplateLang: 'en_US',
  waTemplateHasBodyParam: false,
  replyTimeoutMs: 2500,
};

function signPayload(rawJson, secret = BASE_CONFIG.metaAppSecret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawJson).digest('hex');
}

function makeWebhookPayload(message) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

function waitForCondition(fn, timeoutMs = 2000, stepMs = 20) {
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

let bridge;
let baseUrl;
let wsUrl;
let metaCalls;
let nextMetaHandler;

beforeEach(async () => {
  metaCalls = [];
  nextMetaHandler = async (_url, init) => {
    const payload = JSON.parse(init.body);
    metaCalls.push(payload);
    return {
      ok: true,
      status: 200,
      async json() {
        return { messages: [{ id: `wamid.out.${metaCalls.length}` }] };
      },
    };
  };

  bridge = createBridgeServer(BASE_CONFIG, {
    fetchFn: (...args) => nextMetaHandler(...args),
    heartbeatMs: 60000,
  });

  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const addr = bridge.server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
});

afterEach(async () => {
  await bridge.close();
});

async function connectPhoneWs() {
  const ws = new WebSocket(wsUrl, {
    headers: { Authorization: `Bearer ${BASE_CONFIG.bridgeSecret}` },
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return ws;
}

async function postWebhook(message, { signature } = {}) {
  const raw = JSON.stringify(makeWebhookPayload(message));
  const sig = signature === undefined ? signPayload(raw) : signature;
  return fetch(`${baseUrl}/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(sig !== null ? { 'X-Hub-Signature-256': sig } : {}),
    },
    body: raw,
  });
}

test('GET /webhook verifies valid token and rejects invalid token', async () => {
  const okRes = await fetch(
    `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=${BASE_CONFIG.waVerifyToken}&hub.challenge=987654`
  );
  assert.equal(okRes.status, 200);
  assert.equal(await okRes.text(), '987654');

  const badRes = await fetch(
    `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=987654`
  );
  assert.equal(badRes.status, 403);
});

test('POST /webhook rejects invalid HMAC signature and accepts valid one', async () => {
  const msg = { id: 'wamid.sig.1', from: '905551112233', type: 'text', text: { body: '/durum' } };
  const badRes = await postWebhook(msg, { signature: 'sha256=deadbeef' });
  assert.equal(badRes.status, 401);
  assert.equal(metaCalls.length, 0);

  const goodRes = await postWebhook(msg);
  assert.equal(goodRes.status, 200);
  await waitForCondition(() => metaCalls.length === 1);
  assert.equal(metaCalls[0].type, 'text');
  assert.match(metaCalls[0].text.body, /IG ↔ WA Köprü Durumu/);
});

test('POST /api/forward-to-wa enforces bearer auth and forwards inbound IG messages', async () => {
  const unauthRes = await fetch(`${baseUrl}/api/forward-to-wa`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender: 'Ayşe', text: 'Selam' }),
  });
  assert.equal(unauthRes.status, 401);

  const okRes = await fetch(`${baseUrl}/api/forward-to-wa`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${BASE_CONFIG.bridgeSecret}`,
    },
    body: JSON.stringify({ sender: 'Ayşe', text: 'Selam aşkım', showSenderHeader: true }),
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.queuedForWindow, false);
  assert.equal(metaCalls[0].to, BASE_CONFIG.allowedWaPhone);
  assert.match(metaCalls[0].text.body, /Ayşe \(IG\)/);
  assert.match(metaCalls[0].text.body, /Selam aşkım/);
});

test('POST /api/forward-to-wa handles Meta 131047 error with fallback template and flushes on "aç"', async () => {
  let fail131047 = true;
  nextMetaHandler = async (_url, init) => {
    const payload = JSON.parse(init.body);
    metaCalls.push(payload);
    if (payload.type === 'text' && fail131047) {
      fail131047 = false;
      return {
        ok: false,
        status: 400,
        async json() {
          return {
            error: {
              code: 131047,
              message: 'Re-engagement message',
            },
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { messages: [{ id: `wamid.ok.${metaCalls.length}` }] };
      },
    };
  };

  const ws = await connectPhoneWs();
  const forwardedToIg = [];
  ws.on('message', (raw) => {
    const data = JSON.parse(String(raw));
    if (data.type === 'send_ig_reply') {
      forwardedToIg.push(data);
    }
  });

  const res = await fetch(`${baseUrl}/api/forward-to-wa`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${BASE_CONFIG.bridgeSecret}`,
    },
    body: JSON.stringify({ sender: 'Ayşe', text: 'Neredesin?', showSenderHeader: false }),
  });
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.queuedForWindow, true);
  assert.equal(json.templateSent, true);
  assert.equal(bridge.state.getQueueLength(), 1);
  assert.equal(metaCalls[1].type, 'template');
  assert.equal(metaCalls[1].template.name, 'hello_world');

  // Now user sends "aç" on WhatsApp -> flushes queue, reacts ✅, does NOT forward "aç" to IG
  await postWebhook({ id: 'wamid.open.1', from: '905551112233', type: 'text', text: { body: 'aç' } });
  await waitForCondition(() => metaCalls.length === 4);
  assert.equal(bridge.state.getQueueLength(), 0);
  assert.equal(metaCalls[2].type, 'text');
  assert.equal(metaCalls[2].text.body, 'Neredesin?');
  assert.equal(metaCalls[3].type, 'reaction');
  assert.equal(metaCalls[3].reaction.emoji, '✅');
  assert.equal(forwardedToIg.length, 0);

  ws.close();
});

test('Full 2-way flow: WA reply -> WS send_ig_reply -> reply_ack ok -> WA ✅ reaction', async () => {
  const ws = await connectPhoneWs();
  const received = [];
  ws.on('message', (raw) => {
    const data = JSON.parse(String(raw));
    if (data.type === 'send_ig_reply') {
      received.push(data);
      ws.send(JSON.stringify({ type: 'reply_ack', replyId: data.replyId, ok: true }));
    }
  });

  await postWebhook({
    id: 'wamid.reply.ok',
    from: '+90 555 111 22 33',
    type: 'text',
    text: { body: 'İyiyim aşkım sen?' },
  });

  await waitForCondition(() => metaCalls.length === 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].text, 'İyiyim aşkım sen?');
  assert.equal(metaCalls[0].type, 'reaction');
  assert.equal(metaCalls[0].reaction.message_id, 'wamid.reply.ok');
  assert.equal(metaCalls[0].reaction.emoji, '✅');

  ws.close();
});

test('Failed reply_ack sends ❌ reaction and error message to WhatsApp', async () => {
  const ws = await connectPhoneWs();
  ws.on('message', (raw) => {
    const data = JSON.parse(String(raw));
    if (data.type === 'send_ig_reply') {
      ws.send(
        JSON.stringify({
          type: 'reply_ack',
          replyId: data.replyId,
          ok: false,
          error: 'Instagram bildirimi silinmiş.',
        })
      );
    }
  });

  await postWebhook({
    id: 'wamid.reply.fail',
    from: '905551112233',
    type: 'text',
    text: { body: 'Deneme' },
  });

  await waitForCondition(() => metaCalls.length === 2);
  assert.equal(metaCalls[0].type, 'reaction');
  assert.equal(metaCalls[0].reaction.emoji, '❌');
  assert.equal(metaCalls[1].type, 'text');
  assert.match(metaCalls[1].text.body, /Instagram bildirimi silinmiş/);

  ws.close();
});

test('Ignores unauthorized senders & duplicates; handles media warning and offline phone', async () => {
  // Unauthorized sender
  await postWebhook({
    id: 'wamid.unauth.1',
    from: '905559999999',
    type: 'text',
    text: { body: 'Hack' },
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(metaCalls.length, 0);

  // Non-text media message gets warning
  await postWebhook({
    id: 'wamid.img.1',
    from: '905551112233',
    type: 'image',
  });
  await waitForCondition(() => metaCalls.length === 2);
  assert.equal(metaCalls[0].reaction.emoji, '⚠️');
  assert.match(metaCalls[1].text.body, /sadece metin mesajı/);

  // Duplicate webhook retry ignored
  await postWebhook({
    id: 'wamid.img.1',
    from: '905551112233',
    type: 'image',
  });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(metaCalls.length, 2);

  // Offline phone gets ❌ and notice
  await postWebhook({
    id: 'wamid.offline.1',
    from: '905551112233',
    type: 'text',
    text: { body: 'Selam' },
  });
  await waitForCondition(() => metaCalls.length === 4);
  assert.equal(metaCalls[2].reaction.emoji, '❌');
  assert.match(metaCalls[3].text.body, /bağlı değil/);
});
