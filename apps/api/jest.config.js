/** Unit tests: no database, no network. */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test/unit'],
  testRegex: '\\.spec\\.ts$',
  // jose is ESM-only; transpile it for Jest's CommonJS runtime (Node itself loads it via require(esm)).
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      { tsconfig: 'tsconfig.jest.json', diagnostics: { ignoreCodes: [151001] } },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!\\.pnpm/jose@|jose/)', '/packages/[^/]+/dist/'],
};
