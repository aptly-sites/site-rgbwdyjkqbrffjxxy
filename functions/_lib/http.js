export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const headers = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

export const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...headers, ...extra } });

const unavailable = 'This onboarding request is unavailable. Contact RedSail for help.';
export const unavailableError = () => new HttpError(403, unavailable);

/**
 * Wraps a Pages Function so it accepts one method, rejects cross-site writes and
 * turns errors into JSON. Only status codes and error classes are logged because
 * messages and bodies can contain owner details.
 */
export const handle = (method, run) => async context => {
  try {
    const { request } = context;
    if (request.method !== method) throw new HttpError(405, 'This action is not available.');
    if (method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin) {
      throw new HttpError(403, 'This request must come from the RedSail owner portal.');
    }
    return await run(context);
  } catch (error) {
    if (error instanceof HttpError) {
      const extra = error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {};
      return json({ message: error.message, details: error.details }, error.status, extra);
    }
    console.error('portal error', error?.name, error?.status ?? '', error?.label ?? '');
    return json({ message: 'The portal could not complete that request. Please try again.' }, 500);
  }
};

export async function readJson(request, limit = 60_000) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Expected a JSON request.');
  }
  const text = await request.text();
  if (text.length > limit) throw new HttpError(413, 'That request is too large.');
  try {
    const parsed = JSON.parse(text);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error();
    return parsed;
  } catch {
    throw new HttpError(400, 'That request was not valid.');
  }
}

export function tooMany(seconds = 60) {
  const error = new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
  error.retryAfter = seconds;
  return error;
}

export const clientAddress = request => request.headers.get('CF-Connecting-IP') || 'unknown';
