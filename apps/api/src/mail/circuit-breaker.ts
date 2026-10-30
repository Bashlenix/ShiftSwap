export interface CircuitBreakerOptions {
  /** Consecutive failures that open the circuit. */
  failureThreshold: number;
  /** How long an open circuit refuses calls before letting one trial call through. */
  cooldownMs: number;
  now?: () => number;
}

/**
 * Stops calling a failing dependency for a while instead of hammering it (and waiting for its
 * timeouts) on every call. CLOSED: calls go through. OPEN: calls are refused until the cooldown
 * ends. HALF_OPEN: one trial call is in flight; success closes the circuit, failure reopens it.
 * In memory, per process: fine while one API instance runs (SDD §25).
 */
export class CircuitBreaker {
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private failures = 0;
  private openedAt = 0;
  /** Bumped on every state change, so a late result from a call started before it is ignored. */
  private generation = 0;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Whether a call would be let through right now (does not change state). */
  canCall(): boolean {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'HALF_OPEN') return false;
    return this.now() - this.openedAt >= this.options.cooldownMs;
  }

  /**
   * Returns a ticket to pass to recordSuccess/recordFailure, or undefined when the call is
   * refused. After the cooldown, the first call becomes the trial.
   */
  tryAcquire(): number | undefined {
    if (!this.canCall()) return undefined;
    if (this.state === 'OPEN') this.moveTo('HALF_OPEN');
    return this.generation;
  }

  /** Returns true when this success closed the circuit. */
  recordSuccess(ticket: number): boolean {
    if (ticket !== this.generation) return false;
    this.failures = 0;
    if (this.state === 'CLOSED') return false;
    this.moveTo('CLOSED');
    return true;
  }

  /** Returns true when this failure opened the circuit. */
  recordFailure(ticket: number): boolean {
    if (ticket !== this.generation) return false;
    this.failures++;
    if (this.state === 'CLOSED' && this.failures < this.options.failureThreshold) return false;
    this.openedAt = this.now();
    this.moveTo('OPEN');
    return true;
  }

  private moveTo(state: 'CLOSED' | 'OPEN' | 'HALF_OPEN'): void {
    this.state = state;
    this.generation++;
  }
}
