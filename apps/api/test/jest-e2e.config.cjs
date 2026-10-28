// CommonJS on purpose: Jest loads it without trying (and warning about) ESM first.
const base = require('../jest.config.cjs');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  rootDir: '..',
  testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
  passWithNoTests: false,
  // The suites share one database: never run two files at once, even without --runInBand.
  maxWorkers: 1,
  globalSetup: '<rootDir>/test/setup-db.ts',
};
