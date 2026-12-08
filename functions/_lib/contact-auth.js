import { AptlyError, contactsByEmail, saveContact, startEmailVerification } from './aptly.js';
import { randomId, sha256 } from './crypto.js';
import { allow, createChallenge, fillChallenge, replaceChallenge, resendableChallenge } from './db.js';
import { HttpError, clientAddress, json, readJson, tooMany } from './http.js';
import { checkTurnstile } from './turnstile.js';

const minutes = count => count * 60_000;
const resendDelay = 60_000;
const requestLifetime = minutes(15);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function matchingContactIds(contacts, email) {
  return Array.isArray(contacts) ? [...new Set(contacts.filter(contact => {
    const addresses = [].concat(contact?.email ?? []);
    return typeof contact?._id === 'string' &&
      addresses.some(address => typeof address === 'string' && address.trim().toLowerCase() === email);
  }).map(({ _id }) => _id))] : [];
}

function ownerDetails(input) {
  const firstname = typeof input.firstname === 'string' ? input.firstname.trim() : '';
  const lastname = typeof input.lastname === 'string' ? input.lastname.trim() : '';
  if (!firstname || !lastname || firstname.length > 100 || lastname.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(firstname + lastname)) {
    throw new HttpError(422, 'Enter your first and last name.');
  }
  return { firstname, lastname };
}

/** Sends or initiates registration after returning an identical response for every syntactically valid address. */
async function deliver(env, challenge, email, registration) {
  try {
    let ids = matchingContactIds(await contactsByEmail(env, email), email);
    if (!ids.length && registration) {
      await saveContact(env, { ...registration, email, contactType: 'Owner' });
      ids = matchingContactIds(await contactsByEmail(env, email), email);
    }
    if (!ids.length) return;

    const sent = await startEmailVerification(env, email, {
      emailSubject: 'Your RedSail owner portal code', replyTo: 'info@redsailpm.com',
    });
    const requestId = sent?.requestId ?? sent?.data?.requestId;
    if (requestId) await fillChallenge(env, challenge, requestId, ids);
  } catch (error) {
    console.error('portal error', registration ? 'OwnerRegistrationFailed' : 'SendCodeFailed',
      error instanceof AptlyError ? error.status : error?.name, error?.label ?? '');
  }
}

async function checkSendLimits(env, addressHash, emailHash) {
  if (!(await allow(env, 'start-ip:' + addressHash, 10, requestLifetime)) ||
      !(await allow(env, 'start-email:' + emailHash, 3, requestLifetime))) throw tooMany(900);
}

export async function startContactAuth({ request, env, waitUntil }, register = false) {
  if (!env.APTLY_API_TOKEN) throw new HttpError(503, 'The owner portal is not configured yet.');
  const body = await readJson(request, 4000);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !emailPattern.test(email)) throw new HttpError(422, 'Enter a valid email address.');
  const registration = register ? ownerDetails(body) : null;
  const address = clientAddress(request);
  await checkTurnstile(env, body.turnstileToken, address);

  const emailHash = await sha256(email);
  const addressHash = await sha256(address);
  await checkSendLimits(env, addressHash, emailHash);
  if (register) {
    if (!(await allow(env, 'register-ip:' + addressHash, 3, minutes(15))) ||
        !(await allow(env, 'register-email:' + emailHash, 1, minutes(15)))) throw tooMany(900);
  } else if (!(await allow(env, 'start-gap:' + emailHash, 1, minutes(1)))) throw tooMany(60);

  const challenge = randomId();
  await createChallenge(env, challenge, email, Date.now() + minutes(10));
  waitUntil(deliver(env, challenge, email, registration));
  return json({ challenge });
}

/** A resend carries forward the existing challenge’s address and security check. */
export async function resendContactAuth({ request, env, waitUntil }) {
  if (!env.APTLY_API_TOKEN) throw new HttpError(503, 'The owner portal is not configured yet.');
  const { challenge: previousId } = await readJson(request, 4000);
  const restart = new HttpError(403, 'Start a new verification to receive another code.');
  if (typeof previousId !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(previousId)) throw restart;

  const now = Date.now();
  const since = now - requestLifetime;
  const previous = await resendableChallenge(env, previousId, since);
  if (!previous) throw restart;
  const wait = Math.ceil((previous.created + resendDelay - now) / 1000);
  if (wait > 0) throw tooMany(wait);

  const emailHash = await sha256(previous.email);
  if (!(await allow(env, 'start-gap:' + emailHash, 1, resendDelay))) throw tooMany(60);
  await checkSendLimits(env, await sha256(clientAddress(request)), emailHash);

  const challenge = randomId();
  if (!(await replaceChallenge(env, previousId, challenge, now, now + minutes(10), since))) throw restart;
  waitUntil(deliver(env, challenge, previous.email, null));
  return json({ challenge });
}
