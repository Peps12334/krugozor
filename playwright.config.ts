import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testMatch: '**/*.e2e.ts',
  workers: 1,
  use: {
    ...devices['iPhone SE'],
    browserName: 'chromium',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    timezoneId: 'Europe/Moscow',
  },
});
