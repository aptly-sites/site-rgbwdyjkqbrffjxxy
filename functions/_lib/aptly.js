import { HttpError } from './http.js';

const defaultBase = 'https://core-api.getaptly.com';
const idPattern = /^[A-Za-z0-9]{8,40}$/;

export const ownerBoard = 'tkQT4j6xQw7LQvupq';
export const propertyBoard = 'ZDHsGNbryfnYpjofR';
export const ownerBoardId = env => checkedId(env.REDSAIL_OWNER_BOARD_ID || ownerBoard);
export const propertyBoardId = env => checkedId(env.REDSAIL_PROPERTY_BOARD_ID || propertyBoard);

export class AptlyError extends Error {
  constructor(status, label) {
    super(`Aptly ${label} returned ${status}`);
    this.name = 'AptlyError';
    this.status = status;
    this.label = label;
  }
}

/** Aptly ids go into URLs, so only plain identifiers are allowed through. */
export function checkedId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new HttpError(400, 'That request was not valid.');
  return value;
}

// `APTLY_API_BASE` exists only so local runs and tests can point the portal at a stand-in server.
export async function aptly(env, method, path, { body, form, label } = {}) {
  if (!env.APTLY_API_TOKEN) throw new HttpError(503, 'The owner portal is not configured yet.');
  const headers = { 'x-token': env.APTLY_API_TOKEN, Accept: 'application/json' };
  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let response;
  try {
    response = await fetch((env.APTLY_API_BASE || defaultBase) + path, { method, headers, body: payload, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new AptlyError(0, label || method);
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) throw new AptlyError(response.status, label || method + ' ' + path.split('?')[0].replace(/[A-Za-z0-9]{20,}/g, ':id'));
  return data;
}

const unwrap = data => (data && typeof data === 'object' && !Array.isArray(data) && 'data' in data ? data.data : data);

export const getCard = async (env, board, cardId) =>
  unwrap(await aptly(env, 'GET', `/api/board/${board}/${checkedId(cardId)}`, { label: 'get card' }));

/** Creates the card, or updates it when `_id` is present. Absent fields keep their values. */
export const saveCard = async (env, board, card) =>
  unwrap(await aptly(env, 'POST', `/api/board/${board}`, { body: card, label: 'save card' }));

/** Lists every card matching the rules, a page at a time. */
export async function listCards(env, board, rules, { pageSize = 50, maxPages = 40 } = {}) {
  const cards = [];
  for (let page = 0; page < maxPages; page++) {
    const batch = unwrap(await aptly(env, 'POST', `/api/board/${board}/list`, { body: { page, pageSize, rules }, label: 'list cards' }));
    if (!Array.isArray(batch)) return cards;
    cards.push(...batch);
    if (batch.length < pageSize) return cards;
  }
  // Never quietly hand back a partial list: an owner would see a case missing. Fail loudly instead.
  console.error('portal error', 'ListTooLong', '', 'list cards');
  throw new AptlyError(502, 'list cards');
}

export async function contactsByEmail(env, email) {
  const data = await aptly(env, 'POST', '/api/contacts/by-email', { body: { email, limit: 10 }, label: 'find contacts' });
  return Array.isArray(data?.contacts) ? data.contacts : [];
}

export const saveContact = async (env, contact) =>
  unwrap(await aptly(env, 'POST', '/api/contacts', { body: contact, label: 'save contact' }));

export async function uploadCardFile(env, board, cardId, { name, type, bytes }) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), name);
  return aptly(env, 'POST', `/api/board/${board}/${checkedId(cardId)}/file`, { form, label: 'upload file' });
}

export const startEmailVerification = (env, email, options = {}) =>
  aptly(env, 'POST', '/api/contacts/verify-email', { body: { email, ...options }, label: 'send code' });

export const confirmEmailVerification = (env, requestId, code) =>
  aptly(env, 'POST', `/api/contacts/verify-email/${checkedId(requestId)}/confirm`, { body: { code }, label: 'confirm code' });

const fieldCache = new Map();

/**
 * Looks up a field key by its label so a renamed or re-created field is found without a deploy.
 * Falls back to `fallback` when the label is missing. Cached per isolate for ten minutes.
 */
export async function fieldKey(env, board, label, fallback) {
  const cacheKey = (env.APTLY_API_BASE || '') + board;
  const cached = fieldCache.get(cacheKey);
  let fields = cached && cached.until > Date.now() ? cached.fields : null;
  if (!fields) {
    const data = await aptly(env, 'GET', `/api/schema/${board}`, { label: 'read schema' });
    fields = Array.isArray(data) ? data : unwrap(data) ?? [];
    fieldCache.set(cacheKey, { fields, until: Date.now() + 10 * 60_000 });
  }
  return fields.find(field => field.label === label)?.key ?? fallback ?? null;
}

export const forgetFields = () => fieldCache.clear();
