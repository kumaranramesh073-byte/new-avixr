import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './tests/e2e',
    timeout: 30_000,
    retries: 0,
    use: {
        baseURL: process.env.E2E_BASE_URL || 'http://localhost:4173',
        channel: 'msedge',
        headless: true,
    },
    webServer: process.env.E2E_BASE_URL
        ? undefined
        : {
              command: 'npm run dev -- --port 4173',
              url: 'http://localhost:4173',
              reuseExistingServer: true,
              timeout: 30_000,
          },
});
