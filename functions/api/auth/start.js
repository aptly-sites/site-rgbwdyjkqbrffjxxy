import { AptlyError, contactsByEmail, startEmailVerification } from '../../_lib/aptly.js';
import { findCases } from '../../_lib/cases.js';
import { randomId, sha256 } from '../../_lib/crypto.js';
import { allow, createChallenge, fillChallenge } from '../../_lib/db.js';
import { HttpError, clientAddress, handle, json, readJson, tooMany } from '../../_lib/http.js';
import { checkTurnstile } from '../../_lib/turnstile.js';

const minutes = count => count * 60_000;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Looks the address up and asks Aptly to email a code, but only when there is an onboarding for that person to open. */
async function sendCode(env, challengeId, email) {
  try {
    const contactIds = (await contactsByEmail(env, email)).map(contact => contact._id).filter(Boolean);
    if (!contactIds.length || !(await findCases(env, contactIds)).length) return;
    const sent = await startEmailVerification(env, email, { emailSubject: 'Your RedSail owner portal code', replyTo: 'info@redsailpm.com' });
    const requestId = sent?.requestId ?? sent?.data?.requestId;
    if (requestId) await fillChallenge(env, challengeId, requestId, contactIds);
  } catch (error) {
    // Nothing to tell the person: the answer must not depend on who is an owner. They can ask again in a minute.
    console.error('portal error', 'SendCodeFailed', error instanceof AptlyError ? error.status : error?.name, error?.label ?? '');
  }
}

/**
 * Step one of sign-in. The response is the same, and arrives at the same speed, whether or not the address
 * belongs to an owner with an open onboarding, so the form cannot be used to find out who is a RedSail owner.
 * The lookup and the email happen after the response is sent.
 */
export const onRequest = handle('POST', async ({ request, env, waitUntil }) => {
  // A missing token is a setup problem and looks the same for everyone, so it is reported rather than swallowed.
  if (!env.APTLY_API_TOKEN) throw new HttpError(503, 'The owner portal is not configured yet.');
  const body = await readJson(request, 4000);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !emailPattern.test(email)) throw new HttpError(422, 'Enter a valid email address.');
  const address = clientAddress(request);
  await checkTurnstile(env, body.turnstileToken, address);

  const emailHash = await sha256(email);
  if (!(await allow(env, 'start-ip:' + await sha256(address), 10, minutes(15))) ||
      !(await allow(env, 'start-email:' + emailHash, 3, minutes(15)))) throw tooMany(900);
  if (!(await allow(env, 'start-gap:' + emailHash, 1, minutes(1)))) throw tooMany(60);

  const challenge = randomId();
  await createChallenge(env, challenge, email, Date.now() + minutes(10));
  waitUntil(sendCode(env, challenge, email));
  return json({ challenge });
});
