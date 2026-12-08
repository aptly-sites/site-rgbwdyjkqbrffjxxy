import { fileFields, maxFilesPerField } from '../../../../schema.mjs';
import { propertyBoardId, uploadCardFile, AptlyError } from '../../../_lib/aptly.js';
import { loadCase, recordUpload } from '../../../_lib/cases.js';
import { allow, draftFiles } from '../../../_lib/db.js';
import { checkUpload, maxFileBytes, readBody } from '../../../_lib/files.js';
import { HttpError, handle, tooMany } from '../../../_lib/http.js';
import { withSession } from '../../../_lib/session.js';

export const onRequest = handle('POST', context => withSession(context, async ({ session }) => {
  const { request, env, params } = context;
  const field = new URL(request.url).searchParams.get('field');
  if (!Object.hasOwn(fileFields, field)) throw new HttpError(400, 'That request was not valid.');
  const found = await loadCase(env, session, params.id);
  if (found.property.stage === 'Ready for review') throw new HttpError(409, 'This onboarding has already been submitted.');
  if (!(await allow(env, 'upload:' + found.property._id, 20, 60 * 60_000))) throw tooMany(600);
  const { multiple } = fileFields[field];
  if (multiple && ((await draftFiles(env, found.property._id))[field]?.length ?? 0) >= maxFilesPerField) {
    throw new HttpError(409, `You can attach up to ${maxFilesPerField} files here.`);
  }

  const body = await readBody(request, maxFileBytes + 200_000);
  let form;
  try {
    form = await new Response(body, { headers: { 'Content-Type': request.headers.get('Content-Type') || '' } }).formData();
  } catch {
    throw new HttpError(400, 'Choose a file to attach.');
  }
  const upload = await checkUpload(form.get('file'));
  let stored;
  try {
    stored = await uploadCardFile(env, propertyBoardId(env), found.property._id, upload);
  } catch (error) {
    if (error instanceof AptlyError && error.status === 400) throw new HttpError(415, 'That file could not be accepted. Try a PDF, JPG, PNG, HEIC or DOCX file.');
    throw error;
  }
  const fileId = stored?.fileId ?? stored?.data?.fileId;
  if (!fileId) throw new AptlyError(502, 'upload file');
  await recordUpload(env, found.property._id, field, { id: fileId, name: upload.name, size: upload.bytes.length }, { multiple });
  return { files: await draftFiles(env, found.property._id) };
}));
