import { caseState, loadCase, submitCase } from '../../../_lib/cases.js';
import { handle, readJson } from '../../../_lib/http.js';
import { withSession } from '../../../_lib/session.js';

export const onRequest = handle('POST', context => withSession(context, async ({ session }) => {
  const input = await readJson(context.request);
  await submitCase(context.env, await loadCase(context.env, session, context.params.id), input);
  // Read the case again so the receipt reflects what Aptly now holds.
  return caseState(context.env, await loadCase(context.env, session, context.params.id));
}));
