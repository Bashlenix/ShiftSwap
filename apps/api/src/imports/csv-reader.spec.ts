import { readCsv, unescapeCell } from './csv-reader';

const COLS = ['external_id', 'display_name', 'email'] as const;

describe('readCsv', () => {
  it('reads comma and BOM semicolon files to equal rows', () => {
    const comma = readCsv('external_id,display_name,email\nA1,"Doe; Jo",a@x.de\n', COLS);
    const semi = readCsv('﻿external_id;display_name;email\r\nA1;"Doe; Jo";a@x.de\r\n', COLS);
    expect(comma.errors).toEqual([]);
    expect(semi.errors).toEqual([]);
    expect(comma.rows).toEqual(semi.rows);
    expect(comma.rows[0]).toEqual({
      line: 2,
      values: { external_id: 'A1', display_name: 'Doe; Jo', email: 'a@x.de' },
    });
    expect(comma.listSeparator).toBe(';');
    expect(semi.listSeparator).toBe('|');
  });

  it('accepts columns in any order and case, trimmed', () => {
    const r = readCsv(' EMAIL ,External_ID,Display_Name\nm@x.de,A1,Jo\n', COLS);
    expect(r.errors).toEqual([]);
    expect(r.rows[0].values).toEqual({ external_id: 'A1', display_name: 'Jo', email: 'm@x.de' });
  });

  it('reports missing and unknown columns', () => {
    const r = readCsv('external_id,display_name,bogus\nA,B,C\n', COLS);
    expect(r.errors).toEqual([
      expect.objectContaining({ row: 0, column: 'email', code: 'MISSING_COLUMN' }),
      expect.objectContaining({ row: 0, column: 'bogus', code: 'UNKNOWN_COLUMN' }),
    ]);
  });

  it('rejects duplicate header columns', () => {
    const r = readCsv('external_id,display_name,email,EMAIL\nA,B,C,D\n', COLS);
    expect(r.rows).toEqual([]);
    expect(r.errors).toEqual([
      expect.objectContaining({ row: 0, column: 'email', code: 'DUPLICATE_COLUMN' }),
    ]);
  });

  it('reports NO_HEADER for an empty file', () => {
    expect(readCsv('', COLS).errors).toEqual([
      expect.objectContaining({ row: 0, column: null, code: 'NO_HEADER' }),
    ]);
    expect(readCsv('\n\n', COLS).errors[0].code).toBe('NO_HEADER');
  });

  it('returns the default list separator ";" with NO_HEADER', () => {
    expect(readCsv('', COLS).listSeparator).toBe(';');
    expect(readCsv('\n\n', COLS).listSeparator).toBe(';');
  });

  it('keeps CRLF inside a quoted cell exactly as written, and normalises record endings', () => {
    const r = readCsv(
      'external_id,display_name,email\r\nA1,"Line1\r\nLine2",a@x.de\r\nA2,Jo,b@x.de\r\n',
      COLS,
    );
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.values.display_name)).toEqual(['Line1\r\nLine2', 'Jo']);
    expect(r.rows.map((x) => x.line)).toEqual([2, 4]);
  });

  it('reports TOO_MANY_ROWS above 5000 data rows', () => {
    const header = 'external_id,display_name,email\n';
    const ok = readCsv(header + 'a,b,c\n'.repeat(5000), COLS);
    expect(ok.errors).toEqual([]);
    const r = readCsv(header + 'a,b,c\n'.repeat(5001), COLS);
    expect(r.errors).toEqual([expect.objectContaining({ row: 0, code: 'TOO_MANY_ROWS' })]);
  });

  it('keeps separators and newlines inside quoted cells', () => {
    const r = readCsv('external_id,display_name,email\nA,"x,\ny",e\n', COLS);
    expect(r.rows[0].values.display_name).toBe('x,\ny');
  });

  it('skips empty lines and counts file lines', () => {
    const r = readCsv('external_id,display_name,email\n\nA,B,C\n\nD,E,F\n', COLS);
    expect(r.rows.map((x) => x.line)).toEqual([3, 5]);
  });

  it('counts lines after multi-line cells', () => {
    const r = readCsv('external_id,display_name,email\nA,"x\ny",C\nD,E,F\n', COLS);
    expect(r.rows.map((x) => x.line)).toEqual([2, 4]);
  });

  it('flags rows with a wrong cell count as INVALID_FORMAT', () => {
    const r = readCsv('external_id,display_name,email\nA,B\nD,E,F\n', COLS);
    expect(r.errors).toEqual([
      expect.objectContaining({ row: 2, column: null, code: 'INVALID_FORMAT' }),
    ]);
    expect(r.rows.map((x) => x.line)).toEqual([3]);
  });
});

describe('readCsv blank rows', () => {
  it('skips rows whose cells are all blank (Excel trailing separators), keeping line numbers', () => {
    const comma = readCsv(
      'external_id,display_name,email\nA1,Jo,\n,,\n   ,  ,\nA2,Al,\n,,\n,,\n',
      COLS,
    );
    const semi = readCsv(
      'external_id;display_name;email\r\nA1;Jo;\r\n;;\r\n  \r\nA2;Al;\r\n;;\r\n;;\r\n',
      COLS,
    );
    for (const r of [comma, semi]) {
      expect(r.errors).toEqual([]);
      expect(r.rows.map((x) => [x.line, x.values.external_id])).toEqual([
        [2, 'A1'],
        [5, 'A2'],
      ]);
    }
  });

  it('does not count blank rows toward the row limit', () => {
    const body = 'external_id,display_name,email\nA1,Jo,\n' + ',,\n'.repeat(6000);
    const r = readCsv(body, COLS);
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(1);
  });
});

describe('unescapeCell', () => {
  it('strips one quote only before = + - @', () => {
    expect(unescapeCell("'-late")).toBe('-late');
    expect(unescapeCell("'=1")).toBe('=1');
    expect(unescapeCell("'+1")).toBe('+1');
    expect(unescapeCell("'@x")).toBe('@x');
    expect(unescapeCell("'hello")).toBe("'hello");
    expect(unescapeCell('=1')).toBe('=1');
    expect(unescapeCell("''-x")).toBe("'-x"); // exports of a value that itself starts with '
  });
});
