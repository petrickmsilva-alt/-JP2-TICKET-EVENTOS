import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['src/**/*.test.ts'], environment: 'node' } },
      {
        test: {
          name: 'integration', include: ['**/*.integration.ts'], environment: 'node',
          globalSetup: ['test/global-setup.ts'], testTimeout: 30_000, hookTimeout: 60_000,
        },
      },
    ],
  },
});
