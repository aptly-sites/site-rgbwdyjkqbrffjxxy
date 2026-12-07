import { caseState, loadCase } from '../../_lib/cases.js';
import { handle } from '../../_lib/http.js';
import { withSession } from '../../_lib/session.js';

export const onRequest = handle('GET', context => withSession(context, async ({ session }) =>
  caseState(context.env, await loadCase(context.env, session, context.params.id))));
