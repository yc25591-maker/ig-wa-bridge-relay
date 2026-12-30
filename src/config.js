/**
 * Normalizes a phone number by stripping all non-digit characters.
 * @param {string | undefined | null} phone
 * @returns {string}
 */
export function normalizePhone(phone) {
  if (!phone) return '';
  return String(phone).replace(/\D/g, '');
}

/**
 * Loads and normalizes configuration from environment variables.
 * @param {Record<string, string | undefined>} env
 */
export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT || '3000', 10);
  const replyTimeoutMs = Number.parseInt(env.REPLY_TIMEOUT_MS || '12000', 10);
  return {
    port: Number.isFinite(port) ? port : 3000,
    bridgeSecret: (env.BRIDGE_SECRET || '').trim(),
    waAccessToken: (env.WA_ACCESS_TOKEN || '').trim(),
    waPhoneNumberId: (env.WA_PHONE_NUMBER_ID || '').trim(),
    waVerifyToken: (env.WA_VERIFY_TOKEN || '').trim(),
    metaAppSecret: (env.META_APP_SECRET || '').trim(),
    allowedWaPhone: normalizePhone(env.ALLOWED_WA_PHONE),
    waGraphVersion: (env.WA_GRAPH_VERSION || 'v21.0').trim(),
    waFallbackTemplate: (env.WA_FALLBACK_TEMPLATE || 'hello_world').trim(),
    waFallbackTemplateLang: (env.WA_FALLBACK_TEMPLATE_LANG || 'en_US').trim(),
    waTemplateHasBodyParam: String(env.WA_TEMPLATE_HAS_BODY_PARAM || 'false').toLowerCase() === 'true',
    replyTimeoutMs: Number.isFinite(replyTimeoutMs) && replyTimeoutMs > 0 ? replyTimeoutMs : 12000,
  };
}

/**
 * Returns a list of missing critical environment variable names for startup logging.
 * @param {ReturnType<typeof loadConfig>} config
 * @returns {string[]}
 */
export function getMissingEnvWarnings(config) {
  const missing = [];
  if (!config.bridgeSecret) missing.push('BRIDGE_SECRET');
  if (!config.waAccessToken) missing.push('WA_ACCESS_TOKEN');
  if (!config.waPhoneNumberId) missing.push('WA_PHONE_NUMBER_ID');
  if (!config.waVerifyToken) missing.push('WA_VERIFY_TOKEN');
  if (!config.allowedWaPhone) missing.push('ALLOWED_WA_PHONE');
  return missing;
}
