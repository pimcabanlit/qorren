// Stable internal IDs for core rows. A core row's ID is derived from its entity and business key
// (a name-based UUID, version 8, from SHA-256), so importing the same record again, from a retried job
// or from another source system, always lands on the same row. Raw rows, batches and issues get
// random UUIDs.

import { createHash, randomUUID } from 'node:crypto';

export function stableId(entity: string, ...keyParts: string[]): string {
  const hex = createHash('sha256').update([entity, ...keyParts].join('\u001f'), 'utf8').digest('hex');
  // RFC 9562 layout: version 8 in the 13th digit, variant 10xx in the 17th.
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function newId(): string {
  return randomUUID();
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
