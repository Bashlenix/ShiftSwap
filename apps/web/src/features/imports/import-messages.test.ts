import { IMPORT_FILE_CODES, IMPORT_ROW_CODES } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { IMPORT_MESSAGES, importMessage, warningMessage } from './import-messages';

describe('import messages', () => {
  it('has plain-English copy for every row and file code', () => {
    for (const code of [...IMPORT_ROW_CODES, ...IMPORT_FILE_CODES]) {
      expect(IMPORT_MESSAGES[code], code).toBeTruthy();
      expect(IMPORT_MESSAGES[code]).not.toMatch(/^[A-Z_]+$/);
    }
  });

  it('falls back to the server message for an unknown code', () => {
    expect(importMessage({ code: 'NEW_THING', message: 'Server says no' })).toBe('Server says no');
    expect(importMessage({ code: 'OVERLAP', message: 'ignored' })).toBe(IMPORT_MESSAGES.OVERLAP);
  });

  it('words the duplicate warning and falls back for unknown warnings', () => {
    expect(warningMessage({ code: 'POSSIBLE_DUPLICATE', message: 'x' })).toMatch(/duplicate/i);
    expect(warningMessage({ code: 'OTHER', message: 'Server warning' })).toBe('Server warning');
  });
});
