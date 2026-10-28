import { isTxConflict, isTxTimeout, retryBackoffMs, busyError, txTimeoutMs } from './apply-retry';

const p2028 = (message: string) => Object.assign(new Error(message), { code: 'P2028' });

const START = 'Transaction API error: Unable to start a transaction in the given time.';
const EXPIRED =
  'Transaction API error: Transaction already closed: A commit cannot be executed on an expired transaction. The timeout for this transaction was 60000 ms, however 60012 ms passed since the start of the transaction.';
const NOT_FOUND = 'Transaction API error: Transaction not found.';

describe('apply-retry classification', () => {
  it('maps an expired or closed interactive transaction to the too-large error', () => {
    expect(isTxTimeout(p2028(EXPIRED))).toBe(true);
    expect(isTxTimeout(p2028(NOT_FOUND))).toBe(true);
    expect(isTxTimeout(new Error('Transaction already closed'))).toBe(true);
  });

  it('does not treat pool acquisition ("Unable to start a transaction") as a timeout', () => {
    expect(isTxTimeout(p2028(START))).toBe(false);
  });

  it('retries pool acquisition like other transient conflicts', () => {
    expect(isTxConflict(p2028(START))).toBe(true);
    expect(isTxConflict(p2028(EXPIRED))).toBe(false);
  });

  it('keeps the existing conflict codes', () => {
    expect(isTxConflict({ code: 'P2034' })).toBe(true);
    expect(isTxConflict(new Error('deadlock detected'))).toBe(true);
    expect(isTxConflict(new Error('boom'))).toBe(false);
  });

  it('treats a start-timeout message without code P2028 as an ordinary error', () => {
    expect(isTxConflict(new Error(START))).toBe(false);
  });

  it('backs off 50 ms times the attempt', () => {
    expect([1, 2, 3].map(retryBackoffMs)).toEqual([50, 100, 150]);
  });

  it('gives 503 SERVICE_UNAVAILABLE for pool exhaustion', () => {
    const e = busyError();
    expect(e.code).toBe('SERVICE_UNAVAILABLE');
    expect(e.message).toBe('The server is busy. Please try again.');
  });
});

describe('txTimeoutMs (test-only env IMPORT_TX_TIMEOUT_MS)', () => {
  it.each([
    [undefined, 60_000],
    ['0', 60_000],
    ['abc', 60_000],
    ['99', 60_000],
    ['600001', 60_000],
    ['1.5', 60_000],
    ['', 60_000],
    ['100', 100],
    ['300', 300],
    ['600000', 600_000],
  ])('%j gives %d', (value, ms) => {
    expect(txTimeoutMs({ IMPORT_TX_TIMEOUT_MS: value })).toBe(ms);
  });
});
