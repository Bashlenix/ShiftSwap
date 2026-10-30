import { Logger } from '@nestjs/common';
import type { AccessLevel } from '@shiftswap/shared';
import type { NextFunction, Request, Response } from 'express';
import { pathOnly } from '../config/log-url';

/**
 * Security-relevant events at `warn`, tagged with `securityEvent` so they can be filtered out of
 * the other logs (`docker compose logs api | grep securityEvent`). IDs, methods and paths only:
 * never emails, names, IP addresses, origins (a Codespace origin holds a GitHub username) or
 * request bodies (SDD §31).
 */
export type SecurityEvent =
  | { securityEvent: 'LOGIN_FAILED' }
  | ({ securityEvent: 'RATE_LIMITED' | 'ORIGIN_BLOCKED' } & RequestFields)
  /** Not an active member: another org's ID, or the user's own org after deactivation. */
  | ({ securityEvent: 'ORG_ACCESS_DENIED' } & OrgFields)
  | ({ securityEvent: 'ACCESS_LEVEL_DENIED'; required: AccessLevel } & OrgFields);

interface RequestFields {
  method: string;
  path: string;
}
interface OrgFields {
  userId: string;
  orgId: string;
}

/** Method and loggable path (no query string, tokens redacted). */
export function requestFields(req: Request): RequestFields {
  return { method: req.method, path: pathOnly(req.originalUrl) };
}

const SIGN_IN_PATH = '/api/auth/sign-in/email';
const logger = new Logger('Security');

export function logSecurityEvent(event: SecurityEvent): void {
  logger.warn(event);
}

/**
 * Logs failed sign-ins and rate-limit hits from the response status, so it covers both Better
 * Auth's limiter and the Nest throttler without hooking into either. A throttled sign-in is
 * RATE_LIMITED only. Nothing is logged when the client hangs up before the response is sent.
 */
export function logStatusSecurityEvents(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    const fields = requestFields(req);
    if (res.statusCode === 429) {
      logSecurityEvent({ securityEvent: 'RATE_LIMITED', ...fields });
    } else if (
      res.statusCode === 401 &&
      fields.method === 'POST' &&
      fields.path.toLowerCase().replace(/\/$/, '') === SIGN_IN_PATH
    ) {
      logSecurityEvent({ securityEvent: 'LOGIN_FAILED' });
    }
  });
  next();
}
