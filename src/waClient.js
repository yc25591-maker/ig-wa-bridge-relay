/**
 * Creates a Meta WhatsApp Cloud API client.
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {typeof globalThis.fetch} fetchFn
 */
export function createWaClient(config, fetchFn = globalThis.fetch) {
  const endpoint = () =>
    `https://graph.facebook.com/${config.waGraphVersion}/${config.waPhoneNumberId}/messages`;

  async function postMessage(payload) {
    if (!config.waAccessToken || !config.waPhoneNumberId) {
      return {
        ok: false,
        status: 0,
        errorCode: null,
        errorMessage: 'WA_ACCESS_TOKEN veya WA_PHONE_NUMBER_ID ayarlanmamış.',
        messageId: null,
      };
    }

    try {
      const response = await fetchFn(endpoint(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.waAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }

      if (!response.ok) {
        const errorCode = data?.error?.code ?? null;
        const errorMessage = data?.error?.message || `HTTP ${response.status}`;
        return {
          ok: false,
          status: response.status,
          errorCode,
          errorMessage,
          messageId: null,
        };
      }

      return {
        ok: true,
        status: response.status,
        errorCode: null,
        errorMessage: null,
        messageId: data?.messages?.[0]?.id ?? null,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        errorCode: null,
        errorMessage: err instanceof Error ? err.message : String(err),
        messageId: null,
      };
    }
  }

  /**
   * Sends a plain text WhatsApp message.
   * Error code 131047 means the 24-hour customer service window expired.
   */
  async function sendText(to, body) {
    return postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: {
        preview_url: false,
        body: String(body ?? '').slice(0, 4096),
      },
    });
  }

  /**
   * Sends an emoji reaction on an incoming WhatsApp message.
   */
  async function sendReaction(to, messageId, emoji) {
    if (!messageId) {
      return { ok: false, status: 0, errorCode: null, errorMessage: 'Missing messageId', messageId: null };
    }
    return postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'reaction',
      reaction: {
        message_id: messageId,
        emoji,
      },
    });
  }

  /**
   * Sends the configured fallback template when the 24-hour messaging window has expired.
   */
  async function sendFallbackTemplate(to, previewText = '') {
    const template = {
      name: config.waFallbackTemplate || 'hello_world',
      language: { code: config.waFallbackTemplateLang || 'en_US' },
    };

    if (config.waTemplateHasBodyParam && previewText) {
      template.components = [
        {
          type: 'body',
          parameters: [
            {
              type: 'text',
              text: String(previewText).replace(/\s+/g, ' ').trim().slice(0, 900),
            },
          ],
        },
      ];
    }

    return postMessage({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template,
    });
  }

  return {
    sendText,
    sendReaction,
    sendFallbackTemplate,
  };
}
