import { defineConfig, devices } from '@playwright/test';

const apiPort = 8090;
const webPort = 5173;

/** End-to-end: real planning API (mock data, development auth) behind the Vite dev server proxy. */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${webPort}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'npm run start -w @planner/planning-api',
      cwd: '../..',
      url: `http://localhost:${apiPort}/v1/health`,
      env: { DATA_SOURCE: 'mock', API_AUTH_MODE: 'dev', API_PORT: String(apiPort) },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    },
    {
      command: `npx vite --port ${webPort} --strictPort`,
      url: `http://localhost:${webPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    }
  ]
});
