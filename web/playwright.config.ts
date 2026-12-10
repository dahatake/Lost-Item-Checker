import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  use: {
    baseURL: process.env.TEST_URL ?? 'https://proud-ocean-09e96c700.4.azurestaticapps.net',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
});
