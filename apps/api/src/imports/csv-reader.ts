import { parse } from 'csv-parse/sync';
import { IMPORT_MAX_ROWS, type ImportRowError } from '@shiftswap/shared';

export type CsvRow = { line: number; values: Record<string, string> };

export interface CsvReadResult {
  rows: CsvRow[];
  /** Separator for multi-value cells: ';' for a ',' file, '|' for a ';' file. */
  listSeparator: ';' | '|';
  errors: ImportRowError[];
}

const fileError = (
  code: ImportRowError['code'],
  message: string,
  column: string | null = null,
): ImportRowError => ({ row: 0, column, code, message });

const newlines = (s: string) => s.split('\n').length - 1;

/** Undo the export's CSV-injection guard: drop exactly one ' from the run of ' before = + - @. */
export function unescapeCell(value: string): string {
  return /^'+[=+\-@]/.test(value) ? value.slice(1) : value;
}

/** `\r\n` and lone `\r` between records become `\n`; quoted cells keep their bytes. */
function normaliseRecordEnds(text: string): string {
  let out = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    if (!quoted && c === '\r') {
      if (text[i + 1] === '\n') i++;
      out += '\n';
    } else {
      out += c;
    }
  }
  return out;
}

export function readCsv(text: string, columns: readonly string[]): CsvReadResult {
  const body = normaliseRecordEnds(text.replace(/^\uFEFF/, ''));
  const firstLine = body.split('\n').find((l) => l.trim() !== '');
  if (firstLine === undefined) {
    return {
      rows: [],
      listSeparator: ';',
      errors: [fileError('NO_HEADER', 'The file has no header row.')],
    };
  }
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const listSeparator = delimiter === ';' ? '|' : ';';

  let records: { record: string[]; raw: string }[];
  try {
    records = (
      parse(body, {
        delimiter,
        bom: true,
        skip_empty_lines: true,
        relax_column_count: true,
        raw: true,
        info: true,
      }) as unknown as { record: string[]; raw: string }[]
    ).map(({ record, raw }) => ({ record, raw }));
  } catch {
    return {
      rows: [],
      listSeparator,
      errors: [
        { row: 0, column: null, code: 'INVALID_FORMAT', message: 'The file is not valid CSV.' },
      ],
    };
  }

  const [head, ...allData] = records;
  const header = head.record.map((h) => h.trim().toLowerCase());
  const errors: ImportRowError[] = [];
  for (const col of columns) {
    if (!header.includes(col)) {
      errors.push(fileError('MISSING_COLUMN', `Missing column "${col}".`, col));
    }
  }
  for (const h of header) {
    if (!columns.includes(h)) {
      errors.push(fileError('UNKNOWN_COLUMN', `Unknown column "${h}".`, h));
    }
  }
  header.forEach((h, i) => {
    if (header.indexOf(h) === i && header.lastIndexOf(h) !== i) {
      errors.push(fileError('DUPLICATE_COLUMN', `Duplicate column "${h}".`, h));
    }
  });
  if (errors.length > 0) return { rows: [], listSeparator, errors };
  // Excel pads files with rows of bare separators: not errors, not counted, lines unchanged.
  const isBlank = (r: { record: string[] }) => r.record.every((c) => c.trim() === '');
  const data = allData.filter((r) => !isBlank(r));
  if (data.length > IMPORT_MAX_ROWS) {
    return {
      rows: [],
      listSeparator,
      errors: [fileError('TOO_MANY_ROWS', `At most ${IMPORT_MAX_ROWS} data rows are allowed.`)],
    };
  }

  const rows: CsvRow[] = [];
  let consumed = newlines(head.raw); // newlines up to the end of the header
  for (const { record, raw } of allData) {
    const leading = /^\n*/.exec(raw)![0].length;
    const line = 1 + consumed + leading;
    consumed += newlines(raw);
    if (isBlank({ record })) continue;
    if (record.length !== header.length) {
      errors.push({
        row: line,
        column: null,
        code: 'INVALID_FORMAT',
        message: `Expected ${header.length} cells but found ${record.length}.`,
      });
      continue;
    }
    const values: Record<string, string> = {};
    header.forEach((h, i) => {
      values[h] = record[i];
    });
    rows.push({ line, values });
  }
  return { rows, listSeparator, errors };
}
