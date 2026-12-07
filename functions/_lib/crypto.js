import { HttpError } from './http.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const base64url = {
  encode(bytes) {
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  decode(text) {
    return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0));
  },
};

/** Signing keys are derived from the Aptly token, so the portal needs only one secret. */
async function signingKey(env, label) {
  if (!env.APTLY_API_TOKEN) throw new HttpError(503, 'The owner portal is not configured yet.');
  const base = await crypto.subtle.importKey('raw', encoder.encode(env.APTLY_API_TOKEN), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('redsail-owner-portal'), info: encoder.encode(label) },
    base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'],
  );
}

/** Signed, expiring token. `payload.exp` is a millisecond timestamp. */
export async function seal(env, label, payload) {
  const body = base64url.encode(encoder.encode(JSON.stringify(payload)));
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env, label), encoder.encode(body));
  return body + '.' + base64url.encode(new Uint8Array(mac));
}

export async function unseal(env, label, token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const valid = await crypto.subtle.verify('HMAC', await signingKey(env, label), base64url.decode(parts[1]), encoder.encode(parts[0]));
    if (!valid) return null;
    const payload = JSON.parse(decoder.decode(base64url.decode(parts[0])));
    return payload && typeof payload.exp === 'number' && payload.exp > now ? payload : null;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }
}

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export const randomId = () => base64url.encode(crypto.getRandomValues(new Uint8Array(18)));
