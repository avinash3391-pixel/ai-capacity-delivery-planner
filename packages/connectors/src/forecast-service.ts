import { bootstrapEffortQuantiles, MIN_HISTORY_RECORDS } from '@planner/planning';
import { z } from 'zod';

export interface EffortQuantilesRequest {
  ratios: number[];
  remainingHours: number[];
  runs?: number;
  seed?: number;
  quantiles?: number[];
}

const responseSchema = z.object({
  runs: z.number().int().positive(),
  quantiles: z.record(z.string(), z.number().nonnegative()),
  calibration: z.enum(['UNCALIBRATED', 'BACKTESTED'])
});

export type EffortQuantilesResponse = z.infer<typeof responseSchema> & { source: 'SERVICE' | 'LOCAL' };

export class ForecastServiceClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5000,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async effortQuantiles(request: EffortQuantilesRequest): Promise<EffortQuantilesResponse> {
    const response = await this.fetchImpl(new URL('/v1/effort-quantiles', this.baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!response.ok) throw new Error(`Forecast service returned HTTP ${response.status}.`);
    return { ...responseSchema.parse(await response.json()), source: 'SERVICE' };
  }
}

/** Uses the optional service when configured and healthy; otherwise the identical local bootstrap. */
export async function effortQuantilesWithFallback(
  request: EffortQuantilesRequest,
  client?: ForecastServiceClient
): Promise<EffortQuantilesResponse> {
  if (request.ratios.length < MIN_HISTORY_RECORDS) {
    throw new Error(`At least ${MIN_HISTORY_RECORDS} historical ratios are required.`);
  }
  if (client) {
    try {
      return await client.effortQuantiles(request);
    } catch {
      // Fall through to the local implementation; the service is an optional accelerator.
    }
  }
  const runs = request.runs ?? 2000;
  return {
    runs,
    quantiles: bootstrapEffortQuantiles(request.ratios, request.remainingHours, { ...request, runs }),
    calibration: 'UNCALIBRATED',
    source: 'LOCAL'
  };
}
