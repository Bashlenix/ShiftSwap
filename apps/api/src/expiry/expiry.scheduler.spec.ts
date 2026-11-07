import { Logger } from '@nestjs/common';
import { SCHEDULE_INTERVAL_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { ExpiryScheduler } from './expiry.scheduler';
import type { TradesService } from '../trades/trades.service';
import type { OffersService } from '../offers/offers.service';

describe('ExpiryScheduler', () => {
  const make = (
    expireDue: jest.Mock,
    tradesExpireDue: jest.Mock = jest.fn().mockResolvedValue(0),
  ) =>
    new ExpiryScheduler(
      { expireDue } as unknown as OffersService,
      { expireDue: tradesExpireDue } as unknown as TradesService,
    );

  let log: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('runs every 5 minutes', () => {
    const meta = Reflect.getMetadata(SCHEDULE_INTERVAL_OPTIONS, ExpiryScheduler.prototype.tick);
    expect(meta).toEqual({ timeout: 5 * 60 * 1000 });
  });

  it('calls expireDue once per tick and logs only the count', async () => {
    const expireDue = jest.fn().mockResolvedValue(3);
    const scheduler = make(expireDue);
    await scheduler.tick();
    await scheduler.tick();
    expect(expireDue).toHaveBeenCalledTimes(2);
    expect(expireDue.mock.calls[0][0]).toBeInstanceOf(Date);
    expect(log).toHaveBeenCalledWith({ expired: 3 });
  });

  it('expires offers and trades each tick and logs both counts', async () => {
    const offers = jest.fn().mockResolvedValue(1);
    const trades = jest.fn().mockResolvedValue(2);
    await make(offers, trades).tick();
    expect(offers).toHaveBeenCalledTimes(1);
    expect(trades).toHaveBeenCalledTimes(1);
    expect(trades.mock.calls[0][0]).toBeInstanceOf(Date);
    expect(log).toHaveBeenCalledWith({ expired: 1 });
    expect(log).toHaveBeenCalledWith({ expiredTrades: 2 });
  });

  it('still expires trades when the offers sweep fails, and vice versa', async () => {
    const trades = jest.fn().mockResolvedValue(0);
    await make(jest.fn().mockRejectedValue(new Error('x')), trades).tick();
    expect(trades).toHaveBeenCalledTimes(1);
    const offers = jest.fn().mockResolvedValue(0);
    await make(offers, jest.fn().mockRejectedValue(new Error('x'))).tick();
    expect(offers).toHaveBeenCalledTimes(1);
  });

  it('stays silent when nothing expired', async () => {
    const scheduler = make(jest.fn().mockResolvedValue(0));
    await scheduler.tick();
    expect(log).not.toHaveBeenCalled();
  });

  it('swallows and logs errors by name only', async () => {
    const boom = new TypeError('secret detail anna@example.com');
    const expireDue = jest.fn().mockRejectedValue(boom);
    const scheduler = make(expireDue);
    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith({ err: 'TypeError' });
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
  });
});
