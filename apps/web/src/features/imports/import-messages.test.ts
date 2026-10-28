import { IMPORT_FILE_CODES, IMPORT_ROW_CODES } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { IMPORT_MESSAGES, importMessage, warningMessage } from './import-messages';

describe('import messages', () => {
  it('has plain-English copy for every row and file code', () => {
    for (const code of [...IMPORT_ROW_CODES, ...IMPORT_FILE_CODES]) {
      // OVERLAP is only ever a whole-row error, so the server message always words it.
      if (code === 'OVERLAP') continue;
      const text = (IMPORT_MESSAGES as Record<string, string>)[code];
      expect(text, code).toBeTruthy();
      expect(text).not.toMatch(/^[A-Z_]+$/);
    }
  });

  it('has no shared copy for OVERLAP: the server message is used', () => {
    expect(Object.hasOwn(IMPORT_MESSAGES, 'OVERLAP')).toBe(false);
  });

  it('falls back to the server message for an unknown code', () => {
    expect(importMessage({ code: 'NEW_THING', message: 'Server says no' })).toBe('Server says no');
    expect(importMessage({ code: 'OVERLAP', message: 'Server says overlap' })).toBe(
      'Server says overlap',
    );
  });

  it('words the admin-only and duplicate codes for both member and shift files', () => {
    expect(IMPORT_MESSAGES.ACCESS_LEVEL_FORBIDDEN).toBe(
      'Only an admin can set or change access levels.',
    );
    expect(IMPORT_MESSAGES.DUPLICATE_IN_FILE).toBe(
      'This value appears more than once in the file.',
    );
  });

  it('shows the more specific server message for INVALID_FORMAT and whole-row errors', () => {
    expect(
      importMessage({
        row: 4,
        column: 'start',
        code: 'INVALID_FORMAT',
        message: 'Use the format HH:mm.',
      }),
    ).toBe('Use the format HH:mm.');
    expect(
      importMessage({
        row: 7,
        column: null,
        code: 'INVALID_FORMAT',
        message: 'Expected 8 cells but found 5.',
      }),
    ).toBe('Expected 8 cells but found 5.');
    expect(
      importMessage({
        row: 9,
        column: null,
        code: 'OVERLAP',
        message: 'Overlaps the shift on row 3.',
      }),
    ).toBe('Overlaps the shift on row 3.');
    // A column-level error keeps the shared copy; so does a file-level error (row 0).
    expect(importMessage({ row: 2, column: 'date', code: 'REQUIRED', message: 'x' })).toBe(
      IMPORT_MESSAGES.REQUIRED,
    );
    expect(importMessage({ row: 0, column: null, code: 'NO_HEADER', message: 'x' })).toBe(
      IMPORT_MESSAGES.NO_HEADER,
    );
  });

  it('words the duplicate warning and falls back for unknown warnings', () => {
    expect(warningMessage({ code: 'POSSIBLE_DUPLICATE', message: 'x' })).toMatch(/duplicate/i);
    expect(warningMessage({ code: 'OTHER', message: 'Server warning' })).toBe('Server warning');
  });
});
