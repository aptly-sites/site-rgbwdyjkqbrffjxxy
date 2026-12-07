import { json } from '../_lib/http.js';
import { turnstileSiteKey } from '../_lib/turnstile.js';

export const onRequest = ({ env }) => json({ turnstileSiteKey: turnstileSiteKey(env) });
