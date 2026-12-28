import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/api/**/*.test.ts', 'tests/**/*.test.ts'], environment: 'node',
    // Las pruebas sobre PostgreSQL (PGlite) preparan la base sembrada una vez por archivo: tardan más que en memoria.
    testTimeout: 60_000}});
