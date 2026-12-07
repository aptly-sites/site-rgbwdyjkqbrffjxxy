import { handle, json } from '../../_lib/http.js';
import { clearSession } from '../../_lib/session.js';

export const onRequest = handle('POST', ({ request }) => json({ signedOut: true }, 200, { 'Set-Cookie': clearSession(request) }));
