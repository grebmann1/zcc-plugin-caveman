import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['*.test.ts', 'benchmark/*.test.ts', 'tests/*.test.mjs', 'tests/*.test.ts'] },
});
