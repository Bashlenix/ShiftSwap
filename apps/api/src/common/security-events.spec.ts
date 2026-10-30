import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { logStatusSecurityEvents } from './security-events';

describe('logStatusSecurityEvents', () => {
  afterEach(() => jest.restoreAllMocks());

  const respond = (method: string, originalUrl: string, statusCode: number) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const res = Object.assign(new EventEmitter(), { statusCode });
    const next = jest.fn() as NextFunction;
    logStatusSecurityEvents({ method, originalUrl } as Request, res as unknown as Response, next);
    expect(next).toHaveBeenCalled();
    res.emit('finish');
    return warn;
  };

  it('logs a failed sign-in without anything about the user', () => {
    const warn = respond('POST', '/api/auth/sign-in/email', 401);
    expect(warn).toHaveBeenCalledWith({ securityEvent: 'LOGIN_FAILED' });
  });

  it('logs any 429 with the path but not the query or an invite token', () => {
    const warn = respond('POST', '/api/v1/invites/secret-token/accept?x=1', 429);
    expect(warn).toHaveBeenCalledWith({
      securityEvent: 'RATE_LIMITED',
      method: 'POST',
      path: '/api/v1/invites/:token/accept',
    });
  });

  it('matches the sign-in route regardless of case and trailing slash', () => {
    const warn = respond('POST', '/API/Auth/Sign-In/Email/', 401);
    expect(warn).toHaveBeenCalledWith({ securityEvent: 'LOGIN_FAILED' });
  });

  it('ignores other responses, including a 401 from another route', () => {
    expect(respond('GET', '/api/v1/me', 401)).not.toHaveBeenCalled();
    expect(respond('POST', '/api/auth/sign-in/email', 200)).not.toHaveBeenCalled();
  });
});
