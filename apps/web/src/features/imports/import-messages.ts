import type { ImportFileCode, ImportRowCode } from '@shiftswap/shared';

/**
 * Shared copy for the import problems that read the same everywhere. A code without copy (an
 * unknown one, or OVERLAP, which is always a whole-row error) shows the server message instead.
 */
export const IMPORT_MESSAGES: Record<Exclude<ImportRowCode | ImportFileCode, 'OVERLAP'>, string> = {
  REQUIRED: 'This value is required.',
  INVALID_FORMAT: 'This value is not in the expected format.',
  TOO_LONG: 'This value is too long.',
  DUPLICATE_IN_FILE: 'This value appears more than once in the file.',
  UNKNOWN_SKILL: "This skill doesn't exist in your organisation.",
  UNKNOWN_ASSIGNEE: 'No member has this ID.',
  ASSIGNEE_DEACTIVATED: 'This member is deactivated and cannot be assigned.',
  MEMBER_DEACTIVATED: 'This member is deactivated and cannot be changed.',
  EMAIL_TAKEN: 'This email already belongs to another member.',
  EMAIL_CHANGE_NOT_ALLOWED: "A member's email cannot be changed by import.",
  ACCESS_LEVEL_FORBIDDEN: 'Only an admin can set or change access levels.',
  LAST_ADMIN: 'This would remove the last admin of the organisation.',
  INVALID_TIME: "This time doesn't exist on that day (clocks change).",
  SHIFT_TOO_LONG: 'A shift can be at most 16 hours long.',
  SHIFT_DELETED: 'This shift was deleted and cannot be updated.',
  MISSING_COLUMN: 'A required column is missing from the header.',
  UNKNOWN_COLUMN: 'The header has a column we do not recognise.',
  DUPLICATE_COLUMN: 'The header lists the same column twice.',
  NO_HEADER: 'The file needs a header row as its first line.',
  TOO_MANY_ROWS: 'The file has too many rows (at most 5,000), or took too long to import.',
  FILE_TOO_LARGE: 'The file is larger than 1 MB.',
};

const WARNING_MESSAGES: Record<string, string> = {
  POSSIBLE_DUPLICATE: 'This looks like a duplicate of an existing record.',
};

const lookup = (
  map: Record<string, string>,
  { code, message }: { code: string; message: string },
) => (Object.hasOwn(map, code) ? map[code] : message);

/**
 * INVALID_FORMAT and whole-row errors (column null, row > 0) vary too much for one sentence:
 * the server message says exactly what is wrong. File errors (row 0) keep the shared copy.
 */
export const importMessage = (e: {
  code: string;
  message: string;
  row?: number;
  column?: string | null;
}) => {
  const wholeRow = e.column === null && (e.row ?? 0) > 0;
  return e.code === 'INVALID_FORMAT' || wholeRow ? e.message : lookup(IMPORT_MESSAGES, e);
};
export const warningMessage = (w: { code: string; message: string }) => lookup(WARNING_MESSAGES, w);
