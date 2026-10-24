export const MEMBER_CSV_COLUMNS = [
  'external_id',
  'display_name',
  'email',
  'skills',
  'weekly_limit_hours',
  'access_level',
] as const;

export const SHIFT_CSV_COLUMNS = [
  'external_id',
  'date',
  'start',
  'end',
  'required_skills',
  'assignee_external_id',
  'location',
  'notes',
] as const;

export const IMPORT_MAX_BYTES = 1_048_576;
export const IMPORT_MAX_ROWS = 5000;

/** Codes for errors tied to a row (row >= 1). */
export const IMPORT_ROW_CODES = [
  'REQUIRED',
  'INVALID_FORMAT',
  'TOO_LONG',
  'DUPLICATE_IN_FILE',
  'UNKNOWN_SKILL',
  'UNKNOWN_ASSIGNEE',
  'ASSIGNEE_DEACTIVATED',
  'MEMBER_DEACTIVATED',
  'EMAIL_TAKEN',
  'EMAIL_CHANGE_NOT_ALLOWED',
  'ACCESS_LEVEL_FORBIDDEN',
  'LAST_ADMIN',
  'INVALID_TIME',
  'SHIFT_TOO_LONG',
  'OVERLAP',
  'SHIFT_DELETED',
] as const;

/** Codes for errors about the whole file (row 0). */
export const IMPORT_FILE_CODES = [
  'MISSING_COLUMN',
  'UNKNOWN_COLUMN',
  'DUPLICATE_COLUMN',
  'NO_HEADER',
  'TOO_MANY_ROWS',
  'FILE_TOO_LARGE',
] as const;

export type ImportRowCode = (typeof IMPORT_ROW_CODES)[number];
export type ImportFileCode = (typeof IMPORT_FILE_CODES)[number];

export interface ImportRowError {
  /** 1-based file line (header = 1); 0 for file-level errors. */
  row: number;
  /** Header name, or null for whole-row and file errors. */
  column: string | null;
  code: ImportRowCode | ImportFileCode;
  message: string;
}

export interface ImportWarning {
  row: number;
  code: string;
  message: string;
}

export interface ImportCounts {
  create: number;
  update: number;
  unchanged: number;
}

export interface ImportResultDto {
  dryRun: boolean;
  counts: ImportCounts;
  errors: ImportRowError[];
  warnings: ImportWarning[];
}
