// Where the platform-check spike keeps its last result: one KVS entry per installation. Only the
// consumer writes steps and times; the resolver writes queuedAt before it queues a run.

import { kvs } from '@forge/kvs';
import type { PlatformCheckRecord } from '../shared/platform-check';

const KEY = 'qorren:spike:platform-check';

export async function readPlatformCheck(): Promise<PlatformCheckRecord> {
  return (await kvs.get<PlatformCheckRecord>(KEY)) ?? {};
}

export async function writePlatformCheck(record: PlatformCheckRecord): Promise<void> {
  await kvs.set(KEY, record);
}
