import { AptlyError, confirmEmailVerification, contactsByEmail } from '../../_lib/aptly.js';
import { matchingContactIds } from '../../_lib/contact-auth.js';
import { caseSummary, findCases } from '../../_lib/cases.js';
import { sha256 } from '../../_lib/crypto.js';
import { allow, closeChallenge, spendChallengeAttempt } from '../../_lib/db.js';
import { HttpError, clientAddress, handle, json, readJson, tooMany } from '../../_lib/http.js';
import { issueSession } from '../../_lib/session.js';

const retry = 'Start a new verification to receive another code.';
const wrong = 'That code did not work. Check the email and try again.';

export const onRequest = handle('POST', async ({ request, env }) => {
  const body = await readJson(request, 4000);
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (typeof body.challenge !== 'string' || !/^[A-Za-z0-9_-]{20,40}$/.test(body.challenge)) throw new HttpError(403, retry);
  if (!(await allow(env, 'verify-ip:' + await sha256(clientAddress(request)), 30, 15 * 60_000))) throw tooMany(900);
  const challenge = await spendChallengeAttempt(env, body.challenge, 5);
  if (!challenge) throw new HttpError(403, retry);
  if (!/^\d{6}$/.test(code)) throw new HttpError(422, wrong);

  let contactIds;
  try {
    // A sign-in that never had a code sent still makes the same call, so the timing does not reveal it.
    const requestId = challenge.requestId || Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const result = await confirmEmailVerification(env, requestId, code);
    const payload = result?.data ?? result;
    if (!challenge.requestId || payload?.verified !== true) throw new HttpError(422, wrong);
    // Aptly confirms the contact IDs but may omit their email fields.
    const verifiedIds = new Set(Array.isArray(payload.contacts) ? payload.contacts.map(contact => contact?._id) : []);
    const boundIds = challenge.contactIds.filter(contactId => verifiedIds.has(contactId));
    if (!boundIds.length) throw new HttpError(422, wrong);
    const currentIds = new Set(matchingContactIds(await contactsByEmail(env, challenge.email), challenge.email));
    contactIds = boundIds.filter(contactId => currentIds.has(contactId));
    if (!contactIds.length) throw new HttpError(422, wrong);
  } catch (error) {
    if (error instanceof AptlyError && [400, 401, 404].includes(error.status)) throw new HttpError(422, wrong);
    throw error;
  }
  await closeChallenge(env, challenge.id);
  const { cookie, expiresAt } = await issueSession(env, request, contactIds, challenge.email);
  const cases = (await findCases(env, contactIds)).map(caseSummary);
  return json({ cases, expiresAt }, 200, { 'Set-Cookie': cookie });
});
