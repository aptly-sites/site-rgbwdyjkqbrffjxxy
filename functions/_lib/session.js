import { contactsByEmail } from './aptly.js';
import { matchingContactIds } from './contact-auth.js';
import { HttpError, json } from './http.js';
import { seal, unseal } from './crypto.js';

const idleLimit = 20 * 60_000;
const absoluteLimit = 4 * 60 * 60_000;
const label = 'session';

const secure = request => new URL(request.url).protocol === 'https:';
const cookieName = request => (secure(request) ? '__Host-rs_session' : 'rs_session');

function cookieValue(request) {
  const wanted = cookieName(request) + '=';
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const text = part.trim();
    if (text.startsWith(wanted)) return text.slice(wanted.length);
  }
  return '';
}

function cookieHeader(request, value, seconds) {
  return `${cookieName(request)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure(request) ? '; Secure' : ''}`;
}

/** Starts or refreshes a session. `contactIds` are the verified Aptly contacts for the signed-in email. */
export async function issueSession(env, request, contactIds, email, started = Date.now()) {
  const now = Date.now();
  const exp = Math.min(now + idleLimit, started + absoluteLimit);
  const token = await seal(env, label, { contactIds, email, started, exp });
  return { cookie: cookieHeader(request, token, Math.max(0, Math.floor((exp - now) / 1000))), expiresAt: exp };
}

export async function readSession(env, request) {
  const session = await unseal(env, label, cookieValue(request));
  if (!session || !Array.isArray(session.contactIds) || !session.contactIds.length) {
    throw new HttpError(401, 'Verify your access to continue.');
  }
  return session;
}

export const clearSession = request => cookieHeader(request, '', 0);

/** Runs an authenticated action and extends the session on the way out. */
export async function withSession(context, run) {
  const { env, request } = context;
  const session = await readSession(env, request);
  const matchingIds = matchingContactIds(await contactsByEmail(env, session.email), session.email);
  session.contactIds = session.contactIds.filter(id => matchingIds.includes(id));
  if (!session.contactIds.length) throw new HttpError(401, 'Verify your access to continue.');
  const refreshed = await issueSession(env, request, session.contactIds, session.email, session.started);
  const result = await run({ session, expiresAt: refreshed.expiresAt });
  if (result instanceof Response) {
    result.headers.append('Set-Cookie', refreshed.cookie);
    return result;
  }
  return json({ ...result, expiresAt: refreshed.expiresAt }, 200, { 'Set-Cookie': refreshed.cookie });
}
