import { ownerIntakeState } from '../_lib/owner-intake.js';
import { handle } from '../_lib/http.js';
import { withSession } from '../_lib/session.js';

export const onRequest = handle('GET', context => withSession(context,
  async ({ session }) => ({ intake: await ownerIntakeState(context.env, session) })));
