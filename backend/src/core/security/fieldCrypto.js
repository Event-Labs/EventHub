'use strict';
const crypto = require('crypto');

const PREFIX = 'enc';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

class FieldDecryptionError extends Error {
  constructor(message = 'Cannot decrypt credential', code = 'CREDENTIALS_DECRYPTION_FAILED') {
    super(message);
    this.name = 'FieldDecryptionError';
    this.code = code;
    this.statusCode = 500;
  }
}

const masters = {};

for (const [name, value] of Object.entries(process.env)) {
  const m = /^CRED_MASTER_KEY_V(\d+)$/.exec(name);
  if (!m || !value) continue;
  const clean = String(value).trim();
  if (!STRICT_BASE64_RE.test(clean)) {
    throw new Error(`${name} must be valid base64`);
  }
  const buf = Buffer.from(clean, 'base64');
  if (buf.length !== 32) {
    throw new Error(`${name} must decode to exactly 32 bytes`);
  }
  masters[Number(m[1])] = buf;
}

const CURRENT = Number(process.env.CRED_MASTER_KEY_CURRENT || 1);
if (!Number.isInteger(CURRENT) || CURRENT <= 0) {
  throw new Error('CRED_MASTER_KEY_CURRENT must be a positive integer');
}

if (!masters[CURRENT]) {
  if (process.env.NODE_ENV === 'test') {
    masters[CURRENT] = crypto.createHash('sha256').update('test-only-key').digest();
  } else {
    throw new Error(`Missing CRED_MASTER_KEY_V${CURRENT}`);
  }
}

function derive(version, orgId, field) {
  const master = masters[version];
  if (!master) {
    throw new FieldDecryptionError(`Unknown credential key version: ${version}`, 'UNKNOWN_MASTER_KEY_VERSION');
  }
  return Buffer.from(
    crypto.hkdfSync('sha256', master, Buffer.from(String(orgId)), Buffer.from(`eventhub:${field}`), 32)
  );
}

function isEncrypted(v) {
  if (typeof v !== 'string') return false;
  const parts = v.split('.');
  if (parts.length !== 5 || parts[0] !== PREFIX) return false;
  const [, ver, iv, tag, ct] = parts;
  if (!/^[1-9]\d*$/.test(ver)) return false;
  if (!iv || !tag || !ct) return false;
  if (!STRICT_BASE64_RE.test(iv) || !STRICT_BASE64_RE.test(tag) || !STRICT_BASE64_RE.test(ct)) {
    return false;
  }
  try {
    return Buffer.from(iv, 'base64').length === IV_LENGTH && Buffer.from(tag, 'base64').length === AUTH_TAG_LENGTH;
  } catch {
    return false;
  }
}

function encrypt(plain, orgId, field) {
  if (plain === null || plain === undefined) return plain;
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(CURRENT, orgId, field), iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  cipher.setAAD(Buffer.from(`${orgId}:${field}`));
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (tag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Unexpected GCM auth tag length');
  }
  return [PREFIX, CURRENT, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join('.');
}

function encryptIfNeeded(value, orgId, field) {
  if (value === null || value === undefined) return value;
  return isEncrypted(value) ? value : encrypt(value, orgId, field);
}

function decrypt(stored, orgId, field, { allowLegacy = false } = {}) {
  if (stored === null || stored === undefined) return stored;
  if (!isEncrypted(stored)) {
    if (allowLegacy && !String(stored).startsWith(`${PREFIX}.`)) {
      return stored;
    }
    throw new FieldDecryptionError('Credential is not validly encrypted', 'INVALID_CIPHERTEXT_FORMAT');
  }
  try {
    const [, v, iv, tag, ct] = stored.split('.');
    const ivBuf = Buffer.from(iv, 'base64');
    const tagBuf = Buffer.from(tag, 'base64');
    const ctBuf = Buffer.from(ct, 'base64');
    if (ivBuf.length !== IV_LENGTH || tagBuf.length !== AUTH_TAG_LENGTH) {
      throw new FieldDecryptionError('Invalid IV or auth tag length', 'INVALID_CIPHERTEXT_FORMAT');
    }
    const d = crypto.createDecipheriv('aes-256-gcm', derive(Number(v), orgId, field), ivBuf, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    d.setAAD(Buffer.from(`${orgId}:${field}`));
    d.setAuthTag(tagBuf);
    return Buffer.concat([d.update(ctBuf), d.final()]).toString('utf8');
  } catch (err) {
    if (err instanceof FieldDecryptionError) throw err;
    throw new FieldDecryptionError('Cannot decrypt credential', 'CREDENTIALS_DECRYPTION_FAILED');
  }
}

function maskTail(value, visible = 4) {
  const s = String(value || '');
  if (!s || s.startsWith(`${PREFIX}.`) || isEncrypted(s)) return '****';
  return s.length <= visible ? '****' : `****${s.slice(-visible)}`;
}

module.exports = {
  encrypt,
  encryptIfNeeded,
  decrypt,
  isEncrypted,
  maskTail,
  FieldDecryptionError,
};
