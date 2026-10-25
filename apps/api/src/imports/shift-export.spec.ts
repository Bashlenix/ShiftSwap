import { unescapeCell } from './csv-reader';
import { escapeCell, ShiftExporter } from './shift-export';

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

describe('ShiftExporter range start', () => {
  afterEach(() => jest.restoreAllMocks());

  it('starts at the first instant of the local day, whatever the current date', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const exporter = new ShiftExporter({ shift: { findMany } } as never);
    const org = { orgId: 'o', timezone: 'America/Havana' } as never;
    // Havana falls back on 2026-11-01: midnight happens twice and the day starts at 04:00Z.
    for (const now of ['2026-01-15T00:00:00Z', '2026-07-15T00:00:00Z']) {
      jest.spyOn(Date, 'now').mockReturnValue(new Date(now).getTime());
      await exporter.csv(org, { from: '2026-11-01', to: '2026-11-01' });
      expect(findMany.mock.calls.at(-1)![0].where.startAt.gte).toEqual(
        new Date('2026-11-01T04:00:00Z'),
      );
    }
  });
});
