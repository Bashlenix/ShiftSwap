// CommonJS on purpose: Jest loads it without trying (and warning about) ESM first.
// Unit and database tests in one run, so coverage counts code reached by either.
// Needs the database, like test:e2e.
const e2e = require('./jest-e2e.config.cjs');

/** @type {import('jest').Config} */
module.exports = {
  ...e2e,
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/**/*.e2e-spec.ts'],
  collectCoverage: true,
  collectCoverageFrom: [
    '<rootDir>/src/**/*.ts',
    '!<rootDir>/src/**/*.spec.ts',
    '!<rootDir>/src/generated/**',
    '!<rootDir>/src/main.ts',
  ],
  coverageDirectory: '<rootDir>/coverage',
  coverageReporters: ['text-summary', 'lcov'],
  // Floors, not targets: CI fails when coverage drops below them.
  coverageThreshold: { global: { lines: 90, statements: 90, functions: 90, branches: 85 } },
};
