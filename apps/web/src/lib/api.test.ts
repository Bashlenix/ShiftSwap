import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, apiFetchBlob, apiSend, apiSendText } from './api';

function mockFetch(status: number, body?: unknown) {
  const fn = vi.fn().mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

/** Every request names the app origin so the api can build email deep links (SDD §23). */
const origin = { 'x-app-origin': window.location.origin };

describe('api client', () => {
  it('parses code and details from an error body', async () => {
    mockFetch(422, {
      error: { code: 'INELIGIBLE', message: 'no', details: { failedRules: ['OVERLAP'] } },
    });
    const err = await apiFetch('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 422,
      code: 'INELIGIBLE',
      details: { failedRules: ['OVERLAP'] },
    });
  });

  it('apiFetch sends credentials and the x-app-origin header', async () => {
    const fn = mockFetch(200, { ok: true });
    await expect(apiFetch('/x')).resolves.toEqual({ ok: true });
    expect(fn).toHaveBeenCalledWith('/x', { credentials: 'include', headers: origin });
  });

  it('still throws ApiError when the error body is not JSON', async () => {
    mockFetch(502);
    const err = await apiFetch('/x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, code: undefined });
  });

  it('apiSend posts JSON with credentials', async () => {
    const fn = mockFetch(201, { id: 'a' });
    await expect(apiSend('POST', '/x', { a: 1 })).resolves.toEqual({ id: 'a' });
    expect(fn).toHaveBeenCalledWith('/x', {
      method: 'POST',
      credentials: 'include',
      headers: { ...origin, 'content-type': 'application/json' },
      body: '{"a":1}',
    });
  });

  it('apiSend returns undefined for 204 and sends no body when none given', async () => {
    const fn = mockFetch(204);
    await expect(apiSend('DELETE', '/x')).resolves.toBeUndefined();
    expect(fn).toHaveBeenCalledWith('/x', {
      method: 'DELETE',
      credentials: 'include',
      headers: origin,
    });
  });

  it('apiSend throws ApiError with parsed code', async () => {
    mockFetch(409, { error: { code: 'OFFER_ALREADY_FILLED', message: 'x' } });
    await expect(apiSend('POST', '/x')).rejects.toMatchObject({
      status: 409,
      code: 'OFFER_ALREADY_FILLED',
    });
  });

  it('apiSendText posts the raw text as text/csv with credentials and origin', async () => {
    const fn = mockFetch(200, { ok: true });
    await expect(apiSendText('POST', '/x', 'a,b\n')).resolves.toEqual({ ok: true });
    expect(fn).toHaveBeenCalledWith('/x', {
      method: 'POST',
      credentials: 'include',
      headers: { ...origin, 'content-type': 'text/csv' },
      body: 'a,b\n',
    });
  });

  it('apiSendText throws ApiError with parsed code and details', async () => {
    mockFetch(422, { error: { code: 'IMPORT_INVALID', message: 'x', details: { rows: [] } } });
    await expect(apiSendText('POST', '/x', 't')).rejects.toMatchObject({
      status: 422,
      code: 'IMPORT_INVALID',
      details: { rows: [] },
    });
  });

  it('apiFetchBlob returns the blob and the Content-Disposition filename', async () => {
    const fn = vi.fn().mockResolvedValue(
      new Response('x', {
        status: 200,
        headers: { 'content-disposition': 'attachment; filename="shifts-a-to-b.csv"' },
      }),
    );
    vi.stubGlobal('fetch', fn);
    const out = await apiFetchBlob('/x');
    expect(fn).toHaveBeenCalledWith('/x', { credentials: 'include', headers: origin });
    expect(out.filename).toBe('shifts-a-to-b.csv');
    expect(await out.blob.text()).toBe('x');
  });

  it('apiFetchBlob gives a null filename without the header and throws on errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x')));
    expect((await apiFetchBlob('/x')).filename).toBeNull();
    mockFetch(400, { error: { code: 'VALIDATION_FAILED', message: 'x' } });
    await expect(apiFetchBlob('/x')).rejects.toMatchObject({ status: 400 });
  });
});
