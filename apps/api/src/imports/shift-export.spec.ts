import { unescapeCell } from './csv-reader';
import { escapeCell } from './shift-export';

describe('escapeCell', () => {
  it('prefixes cells that start with = + - @', () => {
    expect(escapeCell('=x')).toBe("'=x");
    expect(escapeCell('+1')).toBe("'+1");
    expect(escapeCell('-late')).toBe("'-late");
    expect(escapeCell('@home')).toBe("'@home");
  });

  it('leaves other cells alone', () => {
    expect(escapeCell('plain')).toBe('plain');
    expect(escapeCell("'quoted")).toBe("'quoted");
    expect(escapeCell('')).toBe('');
  });

  it("prefixes a cell that already starts with ' before a trigger, so the round trip is exact", () => {
    expect(escapeCell("'=x")).toBe("''=x");
    expect(escapeCell("'-late")).toBe("''-late");
  });

  it.each(['=x', "'=x", "''=x", "'''=x", '-late', "'-late", '@a', "'+1", 'plain', "'plain", ''])(
    'round-trips %j through unescapeCell',
    (value) => {
      expect(unescapeCell(escapeCell(value))).toBe(value);
    },
  );
});
