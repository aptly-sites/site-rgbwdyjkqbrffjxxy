import { caseSummary, findCases } from '../_lib/cases.js';
import { handle } from '../_lib/http.js';
import { withSession } from '../_lib/session.js';

export const onRequest = handle('GET', context => withSession(context, async ({ session }) => ({
  cases: (await findCases(context.env, session.contactIds)).map(caseSummary),
})));
