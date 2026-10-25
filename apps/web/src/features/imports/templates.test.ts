import { MEMBER_CSV_COLUMNS, SHIFT_CSV_COLUMNS } from '@shiftswap/shared';
import { describe, expect, it } from 'vitest';
import { templateHref } from './templates';

const decode = (href: string) => decodeURIComponent(href.split(',').slice(1).join(','));

describe('templates', () => {
  it('contains exactly the shared columns as a header-only CSV', () => {
    expect(decode(templateHref(MEMBER_CSV_COLUMNS))).toBe(MEMBER_CSV_COLUMNS.join(',') + '\n');
    expect(decode(templateHref(SHIFT_CSV_COLUMNS))).toBe(SHIFT_CSV_COLUMNS.join(',') + '\n');
  });
});
