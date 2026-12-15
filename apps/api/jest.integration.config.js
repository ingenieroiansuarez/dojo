/** Integration tests: require a real PostgreSQL (pnpm db:up && pnpm db:migrate && pnpm db:seed). */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test/integration'],
  testRegex: '\\.int-spec\\.ts$',
  // jose is ESM-only; transpile it for Jest's CommonJS runtime (Node itself loads it via require(esm)).
  transform: {
    '^.+\\.[tj]s$': [
      'ts-jest',
      { tsconfig: 'tsconfig.jest.json', diagnostics: { ignoreCodes: [151001] } },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!\\.pnpm/jose@|jose/)', '/packages/[^/]+/dist/'],
  testTimeout: 20000,
};
