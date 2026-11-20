export const featureFlagNames = [
  'llm',
  'writeBack',
  'meetingLoad',
  'knowledge',
  'forecastService',
  'ahaV3',
  'proactiveAlerts'
] as const;

export type FeatureFlagName = (typeof featureFlagNames)[number];
export type FeatureFlags = Record<FeatureFlagName, boolean>;

export interface FeatureFlagProvider {
  isEnabled(flag: FeatureFlagName): boolean;
  snapshot(): FeatureFlags;
}

export class StaticFeatureFlagProvider implements FeatureFlagProvider {
  constructor(private readonly flags: FeatureFlags) {}

  isEnabled(flag: FeatureFlagName): boolean {
    return this.flags[flag];
  }

  snapshot(): FeatureFlags {
    return { ...this.flags };
  }
}
