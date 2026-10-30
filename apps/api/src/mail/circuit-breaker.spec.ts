import { CircuitBreaker } from './circuit-breaker';

describe('CircuitBreaker', () => {
  let clock: number;
  const make = () =>
    new CircuitBreaker({ failureThreshold: 3, cooldownMs: 1000, now: () => clock });
  const failTimes = (b: CircuitBreaker, n: number) => {
    for (let i = 0; i < n; i++) b.recordFailure(b.tryAcquire()!);
  };

  beforeEach(() => {
    clock = 0;
  });

  it('starts closed and lets calls through', () => {
    const b = make();
    expect(b.canCall()).toBe(true);
    expect(b.tryAcquire()).toBeDefined();
  });

  it('opens after the threshold of consecutive failures and reports the change once', () => {
    const b = make();
    expect(b.recordFailure(b.tryAcquire()!)).toBe(false);
    expect(b.recordFailure(b.tryAcquire()!)).toBe(false);
    const third = b.tryAcquire()!;
    expect(b.recordFailure(third)).toBe(true);
    expect(b.canCall()).toBe(false);
    expect(b.tryAcquire()).toBeUndefined();
    expect(b.recordFailure(third)).toBe(false);
  });

  it('a success resets the failure count', () => {
    const b = make();
    failTimes(b, 2);
    expect(b.recordSuccess(b.tryAcquire()!)).toBe(false);
    failTimes(b, 2);
    expect(b.canCall()).toBe(true);
  });

  it('after the cooldown lets exactly one trial call through', () => {
    const b = make();
    failTimes(b, 3);
    clock = 999;
    expect(b.canCall()).toBe(false);
    clock = 1000;
    expect(b.canCall()).toBe(true);
    expect(b.tryAcquire()).toBeDefined();
    expect(b.canCall()).toBe(false);
    expect(b.tryAcquire()).toBeUndefined();
  });

  it('a successful trial closes the circuit', () => {
    const b = make();
    failTimes(b, 3);
    clock = 1000;
    expect(b.recordSuccess(b.tryAcquire()!)).toBe(true);
    expect(b.canCall()).toBe(true);
    failTimes(b, 2);
    expect(b.canCall()).toBe(true);
  });

  it('a failed trial reopens the circuit for a fresh cooldown', () => {
    const b = make();
    failTimes(b, 3);
    clock = 1500;
    expect(b.recordFailure(b.tryAcquire()!)).toBe(true);
    clock = 2499;
    expect(b.canCall()).toBe(false);
    clock = 2500;
    expect(b.canCall()).toBe(true);
  });

  it('ignores late results from calls started before the circuit changed', () => {
    const b = make();
    const slow = b.tryAcquire()!;
    failTimes(b, 3);
    // A slow call that started while closed must not close the open circuit early.
    expect(b.recordSuccess(slow)).toBe(false);
    expect(b.canCall()).toBe(false);

    clock = 1000;
    const trial = b.tryAcquire()!;
    // Nor end the trial: the circuit stays half-open until the trial itself reports.
    expect(b.recordFailure(slow)).toBe(false);
    expect(b.canCall()).toBe(false);
    expect(b.recordSuccess(trial)).toBe(true);
    expect(b.canCall()).toBe(true);
  });
});
