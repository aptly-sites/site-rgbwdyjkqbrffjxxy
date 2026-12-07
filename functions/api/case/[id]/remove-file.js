import { loadCase } from '../../../_lib/cases.js';
import { draftFiles, removeDraftFile } from '../../../_lib/db.js';
import { HttpError, handle, readJson } from '../../../_lib/http.js';
import { withSession } from '../../../_lib/session.js';

/** Drops an upload from the draft. The file stays on the Aptly card, where staff can see it, but is not added to the field. */
export const onRequest = handle('POST', context => withSession(context, async ({ session }) => {
  const input = await readJson(context.request, 2000);
  if (typeof input.fileId !== 'string' || input.fileId.length > 64) throw new HttpError(400, 'That request was not valid.');
  const found = await loadCase(context.env, session, context.params.id);
  await removeDraftFile(context.env, found.property._id, input.fileId);
  return { files: await draftFiles(context.env, found.property._id) };
}));
