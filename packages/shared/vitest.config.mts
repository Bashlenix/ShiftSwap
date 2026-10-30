import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'lcov'],
      // Floors, not targets: CI fails when coverage drops below them.
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 85 },
    },
  },
});
