import { realpathSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    // the real path keeps the drive letter's case on Windows; with a lowercase "d:" vi.mock stops matching node_modules
    root: realpathSync.native('.'),
    include: ['test/**/*.e2e-spec.ts'],
  },
});
