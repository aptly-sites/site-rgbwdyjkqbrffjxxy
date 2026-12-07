import { HttpError } from './http.js';

export const maxFileBytes = 10 * 1024 * 1024;

const startsWith = (bytes, signature, offset = 0) => signature.every((value, index) => bytes[offset + index] === value);
const ascii = (bytes, from, to) => String.fromCharCode(...bytes.slice(from, to));

// Extension, the type we pass to Aptly, and a check on the first bytes. The check is what matters: a renamed
// executable or an SVG (which can carry script) fails it whatever the browser said the type was.
const kinds = {
  pdf: { type: 'application/pdf', matches: bytes => startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  png: { type: 'image/png', matches: bytes => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { type: 'image/jpeg', matches: bytes => startsWith(bytes, [0xff, 0xd8, 0xff]) },
  jpeg: { type: 'image/jpeg', matches: bytes => startsWith(bytes, [0xff, 0xd8, 0xff]) },
  heic: { type: 'image/heic', matches: bytes => ascii(bytes, 4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1)$/.test(ascii(bytes, 8, 12)) },
  docx: {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    // A zip that holds a Word document: the part names are stored uncompressed in the zip headers.
    matches: bytes => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && new TextDecoder('latin1').decode(bytes.subarray(0, 65_536)).includes('word/'),
  },
};

export const allowedExtensions = Object.keys(kinds);

export function cleanFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().normalize('NFKD')
    .replace(/[^\w.() -]+/g, '').replace(/\s+/g, ' ').replace(/^\.+/, '').trim().slice(-80);
  return base || 'document';
}

/** Returns `{ name, type, bytes }` for an acceptable upload, or throws a message the owner can act on. */
export async function checkUpload(file) {
  if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') throw new HttpError(400, 'Choose a file to attach.');
  if (!file.size) throw new HttpError(400, 'That file is empty.');
  if (file.size > maxFileBytes) throw new HttpError(413, 'Files can be up to 10 MB.');
  const name = cleanFileName(file.name);
  const extension = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const kind = Object.hasOwn(kinds, extension) ? kinds[extension] : null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!kind || !kind.matches(bytes)) {
    throw new HttpError(415, 'Attach a PDF, JPG, PNG, HEIC or DOCX file.');
  }
  return { name, type: kind.type, bytes };
}

/** Reads an upload body without ever holding more than `limit` bytes, whether or not the request states its length. */
export async function readBody(request, limit) {
  const stated = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(stated) && stated > limit) throw new HttpError(413, 'Files can be up to 10 MB.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Choose a file to attach.');
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new HttpError(413, 'Files can be up to 10 MB.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
