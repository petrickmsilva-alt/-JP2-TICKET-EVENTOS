import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    projects: [
      { test: { name: 'unit', include: ['src/**/*.test.ts'], environment: 'node' } },
      {
        test: {
          name: 'e2e', include: ['test/**/*.e2e.ts'], environment: 'node',
          globalSetup: ['test/global-setup.ts'], testTimeout: 60_000, hookTimeout: 120_000,
        },
      },
    ],
  },
});
