// Checks an upload from the admin page before it is queued. Pure, so every refusal is unit tested.
// The UI Kit file picker sends the file as base64 (sometimes as a data URL); Qorren needs UTF-8 text
// that fits in one background job event.

import { isRawTableName } from './tables';
import { MAX_UPLOAD_BYTES, type RawTableName } from '../shared/data';

export type DecodedUpload = { ok: true; table: RawTableName; fileName: string; text: string } | { ok: false; message: string };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function kb(bytes: number): string {
  return `${Math.ceil(bytes / 1000)} KB`;
}

export function decodeUpload(request: unknown): DecodedUpload {
  if (typeof request !== 'object' || request === null) return { ok: false, message: 'No file was sent.' };
  const { table, fileName, data } = request as Record<string, unknown>;
  if (!isRawTableName(table)) return { ok: false, message: 'Choose what the file contains.' };
  if (typeof fileName !== 'string' || fileName.trim() === '') return { ok: false, message: 'The file has no name.' };
  if (typeof data !== 'string' || data === '') return { ok: false, message: 'The file is empty.' };

  // A data URL starts "data:<type>;base64,".
  const comma = data.startsWith('data:') ? data.indexOf(',') : -1;
  const base64 = (comma >= 0 ? data.slice(comma + 1) : data).replace(/\s/g, '');
  // Refuse a huge payload before decoding it: 4 base64 characters carry 3 bytes.
  if (!BASE64.test(base64) || base64.length % 4 !== 0) return { ok: false, message: 'The file could not be read. Choose it again.' };
  if (base64.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) {
    return { ok: false, message: `The file is about ${kb((base64.length * 3) / 4)}; the limit is ${kb(MAX_UPLOAD_BYTES)}. Split it into smaller files.` };
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) return { ok: false, message: 'The file is empty.' };
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, message: `The file is ${kb(bytes.length)}; the limit is ${kb(MAX_UPLOAD_BYTES)}. Split it into smaller files.` };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // TextDecoder throws a TypeError for bytes that are not UTF-8; that is the answer.
    return { ok: false, message: 'The file is not UTF-8 text. Save it as "CSV UTF-8" and try again.' };
  }
  // Keep only the name: some browsers send a path.
  const name = fileName.trim().split(/[\\/]/).pop()!.slice(0, 255);
  return { ok: true, table, fileName: name, text };
}
