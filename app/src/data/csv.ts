// A small CSV reader (RFC 4180): comma separated, double quotes around values that hold commas,
// quotes or line breaks, and "" for a quote inside a quoted value. Spreadsheet exports often start
// with a UTF-8 byte order mark and use CRLF line ends; both are accepted. Fully blank lines are
// skipped, but each record keeps the line number it started on, so messages can point at the file.

export interface CsvRecord {
  /** 1-based line number in the file where the record starts (the header is line 1). */
  line: number;
  values: string[];
}

export class CsvSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
    this.name = 'CsvSyntaxError';
  }
}

export function parseCsv(text: string): CsvRecord[] {
  const input = text.startsWith('﻿') ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let values: string[] = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let recordLine = 1;

  const endValue = () => {
    values.push(wasQuoted ? value : value.trim());
    value = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endValue();
    const blank = values.length === 1 && values[0] === '';
    if (!blank) records.push({ line: recordLine, values });
    values = [];
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          value += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        if (ch === '\n') line += 1;
        value += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (value.trim() !== '') {
        throw new CsvSyntaxError(`a quote appears inside an unquoted value on line ${line}`, line);
      }
      value = '';
      quoted = true;
      wasQuoted = true;
    } else if (ch === ',') {
      endValue();
    } else if (ch === '\r' && input[i + 1] === '\n') {
      // CRLF: the \n ends the record.
    } else if (ch === '\n' || ch === '\r') {
      endRecord();
      line += 1;
      recordLine = line;
    } else if (wasQuoted) {
      if (ch.trim() !== '') {
        throw new CsvSyntaxError(`text follows a closing quote on line ${line}`, line);
      }
    } else {
      value += ch;
    }
  }
  if (quoted) throw new CsvSyntaxError(`a quoted value starting near line ${recordLine} is never closed`, recordLine);
  if (value !== '' || wasQuoted || values.length > 0) endRecord();
  return records;
}
