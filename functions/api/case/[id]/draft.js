import { caseState, loadCase, storeDraft } from '../../../_lib/cases.js';
import { handle, readJson } from '../../../_lib/http.js';
import { withSession } from '../../../_lib/session.js';

export const onRequest = handle('POST', context => withSession(context, async ({ session }) => {
  const input = await readJson(context.request);
  const found = await loadCase(context.env, session, context.params.id);
  await storeDraft(context.env, found, input);
  return caseState(context.env, found);
}));
