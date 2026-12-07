import { HttpError } from './http.js';

/** Cloudflare Turnstile. Enforced only when TURNSTILE_SECRET is set; the site key is public. */
export const turnstileSiteKey = env => env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY : null;

export async function checkTurnstile(env, token, address) {
  if (!turnstileSiteKey(env)) return;
  const failure = new HttpError(400, 'Complete the security check and try again.');
  if (typeof token !== 'string' || !token || token.length > 2048) throw failure;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  if (address && address !== 'unknown') form.append('remoteip', address);
  let result;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: form, signal: AbortSignal.timeout(10_000),
    });
    result = await response.json();
  } catch {
    throw new HttpError(503, 'The security check is unavailable. Try again in a minute.');
  }
  if (!result?.success) throw failure;
}
