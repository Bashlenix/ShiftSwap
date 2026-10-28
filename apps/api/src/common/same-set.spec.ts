import { sameSet } from './same-set';

describe('sameSet', () => {
  it('compares as sets: order and duplicates do not matter', () => {
    expect(sameSet(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameSet(['a', 'a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameSet([], [])).toBe(true);
  });

  it('is false when one side has a different member', () => {
    expect(sameSet(['a'], ['b'])).toBe(false);
    expect(sameSet(['a', 'b'], ['a'])).toBe(false);
    expect(sameSet(['a'], ['a', 'b'])).toBe(false);
    expect(sameSet(['a', 'a'], ['a', 'b'])).toBe(false);
  });
});
