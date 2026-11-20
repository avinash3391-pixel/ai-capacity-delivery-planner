import { describe, expect, it, vi } from 'vitest';
import { effortQuantilesWithFallback, ForecastServiceClient } from '../src/forecast-service.js';

const request = { ratios: [1, 1, 1, 1, 1, 1], remainingHours: [10, 20], runs: 100 };

describe('forecast service client', () => {
  it('uses a healthy service and validates its response', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ runs: 100, quantiles: { '0.5': 30, '0.85': 31 }, calibration: 'UNCALIBRATED' })
      );
    const client = new ForecastServiceClient('http://forecast.local', 1000, fetchImpl);

    await expect(effortQuantilesWithFallback(request, client)).resolves.toMatchObject({ source: 'SERVICE' });
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe('http://forecast.local/v1/effort-quantiles');
  });

  it('falls back to the local bootstrap when the service fails', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('down', { status: 503 }));
    const client = new ForecastServiceClient('http://forecast.local', 1000, fetchImpl);

    await expect(effortQuantilesWithFallback(request, client)).resolves.toEqual({
      runs: 100,
      quantiles: { '0.5': 30, '0.85': 30 },
      calibration: 'UNCALIBRATED',
      source: 'LOCAL'
    });
  });

  it('rejects malformed service payloads by falling back', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ quantiles: 'bad' }));
    const result = await effortQuantilesWithFallback(
      request,
      new ForecastServiceClient('http://x.local', 1000, fetchImpl)
    );

    expect(result.source).toBe('LOCAL');
  });

  it('requires enough history', async () => {
    await expect(effortQuantilesWithFallback({ ratios: [1], remainingHours: [1] })).rejects.toThrow(
      'historical ratios'
    );
  });
});
