// One plant data job: a list of files imported in dependency order through the same import, then the
// end-of-job defaults. Used by the sample plant loader and by a CSV upload (a list of one file).

import type { Execute } from './db';
import { defaultMachines } from './defaults';
import { importFile, type SourceSystem } from './import-file';
import { RAW_TABLE_NAMES, type FileImportResult, type RawTableName } from '../shared/data';
import { sqlDateTime } from './values';

export interface JobFile {
  table: RawTableName;
  fileName: string;
  text: string;
}

export interface DataJobOptions {
  sourceSystem: SourceSystem;
  startedBy: string | null;
  /** Called after each file, so the admin page can show progress. */
  onProgress?: (results: FileImportResult[]) => Promise<void>;
  clock?: () => Date;
}

export async function runDataJob(execute: Execute, files: JobFile[], options: DataJobOptions): Promise<FileImportResult[]> {
  const clock = options.clock ?? (() => new Date());
  // Files that refer to others go after them: the order of the raw tables in the data dictionary.
  const ordered = [...files].sort((a, b) => RAW_TABLE_NAMES.indexOf(a.table) - RAW_TABLE_NAMES.indexOf(b.table));
  const results: FileImportResult[] = [];
  for (const file of ordered) {
    results.push(await importFile(execute, { ...file, sourceSystem: options.sourceSystem, startedBy: options.startedBy }, clock));
    await options.onProgress?.(results);
  }

  const imported = new Set(results.filter((r) => r.outcome === 'IMPORTED' && r.batchId).map((r) => r.batchId!));
  const warnings = await defaultMachines(execute, imported, sqlDateTime(clock().getTime()));
  return results.map((r) => (r.batchId && warnings.has(r.batchId) ? { ...r, warnings: r.warnings + warnings.get(r.batchId)! } : r));
}
