import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Many tests spawn the CLI or compile every example; hosted CI runners take several seconds for those.
    testTimeout: 30_000,
  },
});
