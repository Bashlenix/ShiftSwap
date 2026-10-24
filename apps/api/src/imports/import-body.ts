import { text, type NextFunction, type Request, type Response } from 'express';

/** Set on the request when the CSV body exceeded the limit; the controller turns it into a 422. */
export const IMPORT_BODY_TOO_LARGE = Symbol('importBodyTooLarge');
export type ImportUploadRequest = Request & { [IMPORT_BODY_TOO_LARGE]?: true };

/** Mount path of the CSV upload parser: the import routes only (SDD §26). */
export const IMPORTS_PATH = '/api/v1/orgs/:orgId/imports';

const parseText = text({ type: ['text/csv', 'text/plain'], limit: '1mb' });

/**
 * Raw CSV body parser. An oversized body does not end the request here: the request goes on
 * to the guards (401/403/404 first) and the controller answers 422 IMPORT_INVALID /
 * FILE_TOO_LARGE. body-parser has drained the stream before it reports the error.
 */
export function importBodyParser(req: Request, res: Response, next: NextFunction): void {
  parseText(req, res, (err?: unknown) => {
    if ((err as { type?: unknown } | undefined)?.type === 'entity.too.large') {
      (req as ImportUploadRequest)[IMPORT_BODY_TOO_LARGE] = true;
      next();
      return;
    }
    next(err as Error | undefined);
  });
}
