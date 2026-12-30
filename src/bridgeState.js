const MAX_SEEN_IDS = 500;
const MAX_QUEUED_INBOUND = 50;

/**
 * Holds live bridge runtime state: active Android WebSocket,
 * webhook deduplication cache, pending reply acknowledgements, and 24h queue.
 */
export function createBridgeState() {
  /** @type {import('ws').WebSocket | null} */
  let phoneSocket = null;
  let phoneInfo = {
    deviceName: null,
    hasReplyAction: false,
    lastSender: null,
    lastNotificationAt: null,
    connectedAt: null,
  };

  /** @type {Set<string>} */
  const seenWaMessageIds = new Set();
  /** @type {string[]} */
  const seenOrder = [];

  /** @type {Map<string, { resolve: (ack: any) => void, timer: NodeJS.Timeout }>} */
  const pendingAcks = new Map();

  /** @type {Array<{ sender: string, formatted: string, timestamp: number }>} */
  const pendingInboundQueue = [];

  function setPhoneSocket(ws) {
    if (phoneSocket && phoneSocket !== ws) {
      try {
        phoneSocket.close(1000, 'Replaced by newer phone connection');
      } catch {
        // Ignore close errors on stale socket
      }
    }
    phoneSocket = ws;
    phoneInfo = {
      ...phoneInfo,
      connectedAt: new Date().toISOString(),
    };
  }

  function clearPhoneSocket(ws) {
    if (phoneSocket === ws) {
      phoneSocket = null;
      phoneInfo = {
        ...phoneInfo,
        hasReplyAction: false,
        connectedAt: null,
      };
      // Fail any awaiting reply acks immediately when phone disconnects
      for (const [replyId, pending] of pendingAcks.entries()) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, error: 'Telefon bağlantısı koptu.' });
        pendingAcks.delete(replyId);
      }
    }
  }

  function isPhoneConnected() {
    return phoneSocket !== null && phoneSocket.readyState === 1; // WebSocket.OPEN
  }

  function getPhoneSocket() {
    return isPhoneConnected() ? phoneSocket : null;
  }

  function updatePhoneInfo(partial) {
    phoneInfo = {
      ...phoneInfo,
      ...partial,
    };
  }

  function getPhoneInfo() {
    return { ...phoneInfo };
  }

  /**
   * Returns true if messageId has already been processed; otherwise records it.
   */
  function markWaMessageSeen(messageId) {
    if (!messageId) return false;
    if (seenWaMessageIds.has(messageId)) return true;
    seenWaMessageIds.add(messageId);
    seenOrder.push(messageId);
    if (seenOrder.length > MAX_SEEN_IDS) {
      const evicted = seenOrder.shift();
      if (evicted) seenWaMessageIds.delete(evicted);
    }
    return false;
  }

  function waitForAck(replyId, timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingAcks.delete(replyId);
        resolve({ ok: false, error: 'Telefon zamanında yanıt vermedi (zaman aşımı).' });
      }, timeoutMs);
      pendingAcks.set(replyId, { resolve, timer });
    });
  }

  function resolveAck(replyId, ackPayload) {
    const pending = pendingAcks.get(replyId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    pendingAcks.delete(replyId);
    pending.resolve(ackPayload);
    return true;
  }

  function enqueueInbound(item) {
    if (pendingInboundQueue.length >= MAX_QUEUED_INBOUND) {
      pendingInboundQueue.shift();
    }
    pendingInboundQueue.push(item);
  }

  function drainInboundQueue() {
    return pendingInboundQueue.splice(0, pendingInboundQueue.length);
  }

  function getQueueLength() {
    return pendingInboundQueue.length;
  }

  function clearAllTimers() {
    for (const [, pending] of pendingAcks.entries()) {
      clearTimeout(pending.timer);
    }
    pendingAcks.clear();
  }

  return {
    setPhoneSocket,
    clearPhoneSocket,
    isPhoneConnected,
    getPhoneSocket,
    updatePhoneInfo,
    getPhoneInfo,
    markWaMessageSeen,
    waitForAck,
    resolveAck,
    enqueueInbound,
    drainInboundQueue,
    getQueueLength,
    clearAllTimers,
  };
}
