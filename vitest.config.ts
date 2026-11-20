import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}'],
    environment: 'node',
    // Dashboard tests use jsdom globals but resolve packages with Node conditions (they also host the real API).
    testTransformMode: { ssr: ['apps/web/test/**'] },
    testTimeout: 20_000
  }
});
