// The contract between the platform-check spike (src/spikes) and the admin page that starts it and
// shows its results. Development only: it goes with the spike once Phase 3 has the real engine.

export interface PlatformCheckStep {
  name: string;
  ok: boolean;
  /** How long the step took on Forge. */
  ms: number;
  /** What happened, in one short line that is safe to show to an admin. */
  detail: string;
}

export interface PlatformCheckRecord {
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  steps?: PlatformCheckStep[];
}

export interface RunPlatformCheckResult {
  /** False when a check was queued less than five minutes ago and has not finished. */
  queued: boolean;
}
