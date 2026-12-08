import { startContactAuth } from '../../_lib/contact-auth.js';
import { handle } from '../../_lib/http.js';

export const onRequest = handle('POST', context => startContactAuth(context, true));
