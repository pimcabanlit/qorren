// The admin page's upload checks (src/data/upload.ts).

import { describe, expect, it } from 'vitest';
import { decodeUpload } from '../../src/data/upload';
import { MAX_UPLOAD_BYTES } from '../../src/shared/data';

const b64 = (text: string | Buffer) => Buffer.from(text).toString('base64');

describe('decodeUpload', () => {
  it('decodes base64 and a data URL to the file text, keeping only the file name', () => {
    expect(decodeUpload({ table: 'raw_item', fileName: 'C:\\exports\\items.csv', data: b64('a,b\n') })).toEqual({
      ok: true,
      table: 'raw_item',
      fileName: 'items.csv',
      text: 'a,b\n',
    });
    expect(decodeUpload({ table: 'raw_item', fileName: 'items.csv', data: `data:text/csv;base64,${b64('ü\n')}` })).toMatchObject({ ok: true, text: 'ü\n' });
  });

  it('refuses an unknown table, a missing name and an empty file', () => {
    expect(decodeUpload({ table: 'core_item', fileName: 'x.csv', data: b64('a') })).toEqual({ ok: false, message: 'Choose what the file contains.' });
    expect(decodeUpload({ table: 'raw_item', fileName: ' ', data: b64('a') })).toMatchObject({ ok: false });
    expect(decodeUpload({ table: 'raw_item', fileName: 'x.csv', data: '' })).toEqual({ ok: false, message: 'The file is empty.' });
    expect(decodeUpload(null)).toMatchObject({ ok: false });
  });

  it('refuses a file over the size limit', () => {
    const result = decodeUpload({ table: 'raw_item', fileName: 'x.csv', data: b64('a'.repeat(MAX_UPLOAD_BYTES + 3)) });
    expect(result).toEqual({ ok: false, message: 'The file is about 91 KB; the limit is 90 KB. Split it into smaller files.' });
  });

  it('refuses text that is not UTF-8, and data that is not base64', () => {
    expect(decodeUpload({ table: 'raw_item', fileName: 'x.csv', data: b64(Buffer.from([0x61, 0xff, 0x62])) })).toEqual({
      ok: false,
      message: 'The file is not UTF-8 text. Save it as "CSV UTF-8" and try again.',
    });
    expect(decodeUpload({ table: 'raw_item', fileName: 'x.csv', data: 'not base64!' })).toMatchObject({ ok: false });
  });
});
