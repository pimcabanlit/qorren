// Data quality issues: what the import found wrong with a file or a row, in words an admin can act
// on. An ERROR rejects the row (it is not promoted to core); a WARNING promotes it and flags it.
// Every issue is written to system_data_quality_issue with the batch it belongs to.

export type IssueType = 'MISSING_VALUE' | 'INVALID_VALUE' | 'DUPLICATE' | 'INVALID_REFERENCE' | 'CYCLE' | 'DEFAULTED';
export type Severity = 'ERROR' | 'WARNING';

export interface QualityIssue {
  issueType: IssueType;
  severity: Severity;
  /** The record the issue is about, when there is one. */
  sourceRecordId?: string;
  fieldName?: string;
  /** Plain text, starting with where in the file the problem is. */
  description: string;
}

/** Where a row is, for messages: `Line 7 (MO-1007)`. */
export function rowLabel(line: number, sourceRecordId?: string): string {
  return sourceRecordId ? `Line ${line} (${sourceRecordId})` : `Line ${line}`;
}

/** A value quoted for a message, cut short so a long cell can't flood the screen. */
export function quoteValue(value: unknown): string {
  const text = String(value);
  return `"${text.length > 40 ? `${text.slice(0, 37)}...` : text}"`;
}

export function rowError(
  issueType: IssueType,
  where: { line: number; sourceRecordId?: string },
  fieldName: string | undefined,
  message: string,
): QualityIssue {
  return {
    issueType,
    severity: 'ERROR',
    sourceRecordId: where.sourceRecordId,
    fieldName,
    description: `${rowLabel(where.line, where.sourceRecordId)}: ${message}`,
  };
}

export function rowWarning(
  issueType: IssueType,
  where: { line: number; sourceRecordId?: string },
  fieldName: string | undefined,
  message: string,
): QualityIssue {
  return { ...rowError(issueType, where, fieldName, message), severity: 'WARNING' };
}
