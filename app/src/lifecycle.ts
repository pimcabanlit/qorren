// Lifecycle trigger: on install and on every major-version upgrade, queue the schema migration.
// The trigger itself returns quickly; the consumer does the slow work.

import { InvocationError, InvocationErrorCode } from '@forge/events';
import { queueSchemaMigration } from './jobs/queue';
import { describeError } from './setup/status';

interface LifecycleEvent {
  retryContext?: { retryCount: number };
}

export async function handler(event: LifecycleEvent): Promise<InvocationError | void> {
  try {
    const jobId = await queueSchemaMigration('LIFECYCLE');
    console.log(`[qorren-lifecycle] Schema migration queued as job ${jobId}`);
  } catch (error) {
    // The platform retries a trigger up to 4 times; back off 5, 25, 125, 625 seconds. If every try
    // fails, the global page queues the migration itself the first time it is opened.
    const retryCount = event.retryContext?.retryCount ?? 0;
    console.log(`[qorren-lifecycle] Could not queue the schema migration: ${describeError(error)}`);
    return new InvocationError({
      retryAfter: Math.pow(5, retryCount + 1),
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  }
}
