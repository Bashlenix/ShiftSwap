import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './errors';
import {
  IMPORT_FILE_CODES,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_ROW_CODES,
  MEMBER_CSV_COLUMNS,
  SHIFT_CSV_COLUMNS,
} from './imports';

describe('import contract', () => {
  it('lists the member and shift columns in order', () => {
    expect(MEMBER_CSV_COLUMNS).toEqual([
      'external_id',
      'display_name',
      'email',
      'skills',
      'weekly_limit_hours',
      'access_level',
    ]);
    expect(SHIFT_CSV_COLUMNS).toEqual([
      'external_id',
      'date',
      'start',
      'end',
      'required_skills',
      'assignee_external_id',
      'location',
      'notes',
    ]);
  });

  it('has the limits and codes', () => {
    expect(IMPORT_MAX_BYTES).toBe(1_048_576);
    expect(IMPORT_MAX_ROWS).toBe(5000);
    expect(IMPORT_ROW_CODES).toContain('EMAIL_TAKEN');
    expect(IMPORT_ROW_CODES).toHaveLength(16);
    expect(IMPORT_FILE_CODES).toEqual([
      'MISSING_COLUMN',
      'UNKNOWN_COLUMN',
      'DUPLICATE_COLUMN',
      'NO_HEADER',
      'TOO_MANY_ROWS',
      'FILE_TOO_LARGE',
    ]);
    expect(ERROR_CODES).toContain('IMPORT_INVALID');
  });
});
