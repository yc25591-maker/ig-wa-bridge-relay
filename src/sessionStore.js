import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SAFE_SESSION_FILE_RE = /^[a-zA-Z0-9._-]+\.json$/;
const DEFAULT_MAX_RAW_BYTES = 350_000;

/**
 * Validates that a session filename is a safe single-segment JSON filename.
 * @param {string} name
 * @returns {boolean}
 */
export function isSafeSessionFilename(name) {
  if (typeof name !== 'string' || !name) return false;
  if (path.basename(name) !== name) return false;
  if (name === '.' || name === '..') return false;
  return SAFE_SESSION_FILE_RE.test(name);
}

/**
 * Returns true if authDir contains a stored creds.json session file.
 * @param {string} authDir
 * @returns {boolean}
 */
export function hasStoredSession(authDir) {
  if (!authDir) return false;
  const credsPath = path.join(authDir, 'creds.json');
  try {
    return fs.statSync(credsPath).isFile();
  } catch {
    return false;
  }
}

/**
 * Restores a gzipped Base64 WhatsApp session backup from env into authDir
 * if creds.json does not already exist.
 * @param {string} authDir
 * @param {string} sessionB64
 */
export function restoreSessionFromEnv(authDir, sessionB64) {
  fs.mkdirSync(authDir, { recursive: true });

  const trimmed = typeof sessionB64 === 'string' ? sessionB64.trim() : '';
  if (!trimmed) {
    return { restored: false, fileCount: 0, reason: 'empty' };
  }

  if (hasStoredSession(authDir)) {
    return { restored: false, fileCount: 0, reason: 'already_present' };
  }

  try {
    const compressed = Buffer.from(trimmed, 'base64');
    if (compressed.length === 0) {
      throw new Error('Boş Base64 oturum verisi.');
    }

    const decompressed = zlib.gunzipSync(compressed).toString('utf8');
    const parsed = JSON.parse(decompressed);

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.v !== 1 ||
      !parsed.files ||
      typeof parsed.files !== 'object' ||
      Array.isArray(parsed.files)
    ) {
      throw new Error('Geçersiz oturum yedeği formatı.');
    }

    let fileCount = 0;
    for (const [name, content] of Object.entries(parsed.files)) {
      if (!isSafeSessionFilename(name) || typeof content !== 'string') {
        console.warn(`[sessionStore] Güvenli olmayan oturum dosyası atlandı: ${name}`);
        continue;
      }
      const targetPath = path.join(authDir, name);
      fs.writeFileSync(targetPath, content, 'utf8');
      fileCount += 1;
    }

    if (fileCount === 0) {
      throw new Error('Oturum yedeğinde geçerli dosya bulunamadı.');
    }

    return { restored: true, fileCount };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[sessionStore] WA_SESSION_B64 geri yüklenemedi: ${message}`);
    return { restored: false, fileCount: 0, error: message };
  }
}

function getFilePriority(name) {
  if (name === 'creds.json') return 0;
  if (name.startsWith('app-state-sync-key-')) return 1;
  if (name.startsWith('lid-mapping-')) return 2;
  return 3;
}

/**
 * Exports JSON session files from authDir into a gzipped Base64 string.
 * Returns null if creds.json does not exist.
 * @param {string} authDir
 * @param {{ maxRawBytes?: number }} [options]
 */
export function exportSessionToB64(authDir, { maxRawBytes = DEFAULT_MAX_RAW_BYTES } = {}) {
  if (!hasStoredSession(authDir)) {
    return null;
  }

  const entries = [];
  for (const entry of fs.readdirSync(authDir, { withFileTypes: true })) {
    if (!entry.isFile() || !isSafeSessionFilename(entry.name)) continue;
    const fullPath = path.join(authDir, entry.name);
    const stat = fs.statSync(fullPath);
    entries.push({
      name: entry.name,
      fullPath,
      mtimeMs: stat.mtimeMs,
      priority: getFilePriority(entry.name),
    });
  }

  entries.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.mtimeMs - a.mtimeMs;
  });

  /** @type {Record<string, string>} */
  const files = {};
  let rawBytes = 0;
  let fileCount = 0;

  for (const item of entries) {
    const content = fs.readFileSync(item.fullPath, 'utf8');
    const size = Buffer.byteLength(content, 'utf8');
    if (item.name !== 'creds.json' && rawBytes + size > maxRawBytes) {
      continue;
    }
    files[item.name] = content;
    rawBytes += size;
    fileCount += 1;
  }

  if (!files['creds.json']) {
    return null;
  }

  const json = JSON.stringify({ v: 1, files });
  const compressed = zlib.gzipSync(Buffer.from(json, 'utf8'));
  const sessionB64 = compressed.toString('base64');

  return {
    sessionB64,
    fileCount,
    rawBytes,
    encodedBytes: Buffer.byteLength(sessionB64, 'utf8'),
  };
}

/**
 * Safely deletes all validated JSON session files in authDir.
 * @param {string} authDir
 */
export function clearSessionDir(authDir) {
  if (!authDir || !fs.existsSync(authDir)) return;
  for (const entry of fs.readdirSync(authDir, { withFileTypes: true })) {
    if (!entry.isFile() || !isSafeSessionFilename(entry.name)) continue;
    try {
      fs.unlinkSync(path.join(authDir, entry.name));
    } catch {
      // Ignore concurrent deletion errors
    }
  }
}
