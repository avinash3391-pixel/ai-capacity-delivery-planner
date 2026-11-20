import { describe, expect, it, vi } from 'vitest';
import { CircuitOpenError, HttpError, redact, ResilientHttpClient, retryDelayFromHeaders } from '../src/http.js';

const noSleep = vi.fn(async (_ms: number) => undefined);
const client = (
  fetchImpl: typeof fetch,
  overrides: Partial<ConstructorParameters<typeof ResilientHttpClient>[0]> = {}
) =>
  new ResilientHttpClient({
    service: 'Test',
    fetchImpl,
    sleep: noSleep,
    random: () => 0.5,
    userAgent: 'planner (ops@example.com)',
    ...overrides
  });

describe('ResilientHttpClient', () => {
  it('retries rate-limited requests using Retry-After and sends a User-Agent', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    noSleep.mockClear();

    await expect(client(fetchImpl).json('https://api.example.com/x')).resolves.toEqual({ ok: true });
    expect(noSleep).toHaveBeenCalledWith(2000);
    expect((fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>)['User-Agent']).toBe(
      'planner (ops@example.com)'
    );
  });

  it('reads X-Ratelimit-Reset as Unix seconds', () => {
    const headers = new Headers({ 'X-Ratelimit-Reset': '1000' });
    expect(retryDelayFromHeaders(headers, 995_000)).toBe(5000);
  });

  it('does not retry client errors or non-idempotent POSTs', async () => {
    const badRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response('bad', { status: 400 }));
    await expect(client(badRequest).request('https://api.example.com/x')).rejects.toMatchObject({
      status: 400,
      retryable: false
    });
    expect(badRequest).toHaveBeenCalledTimes(1);

    const unavailable = vi.fn<typeof fetch>().mockResolvedValue(new Response('down', { status: 503 }));
    await expect(client(unavailable).request('https://api.example.com/x', { method: 'POST' })).rejects.toBeInstanceOf(
      HttpError
    );
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it('opens the circuit after repeated failures and half-opens after the cooldown', async () => {
    let now = 0;
    const failing = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network down'));
    const http = client(failing, { maxRetries: 0, breakerThreshold: 2, breakerCooldownMs: 1000, now: () => now });

    await expect(http.request('https://api.example.com/x')).rejects.toBeInstanceOf(HttpError);
    await expect(http.request('https://api.example.com/x')).rejects.toBeInstanceOf(HttpError);
    await expect(http.request('https://api.example.com/x')).rejects.toBeInstanceOf(CircuitOpenError);
    expect(failing).toHaveBeenCalledTimes(2);

    now = 1500;
    failing.mockResolvedValueOnce(Response.json({ recovered: true }));
    expect(http.circuitState).toBe('HALF_OPEN');
    await expect(http.json('https://api.example.com/x')).resolves.toEqual({ recovered: true });
    expect(http.circuitState).toBe('CLOSED');
  });

  it('redacts credentials from error details', async () => {
    const leaking = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"access_token":"abc123","detail":"Bearer xyz.789"}', { status: 401 }));
    const error = await client(leaking)
      .request('https://api.example.com/x')
      .catch((caught: unknown) => caught);

    expect(String((error as Error).message)).not.toMatch(/abc123|xyz\.789/);
    expect(redact('password=hunter2&user=a')).toBe('password=[redacted]&user=a');
  });
});
