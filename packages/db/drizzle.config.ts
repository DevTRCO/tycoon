import { defineConfig } from 'drizzle-kit';

// Only used to generate SQL migrations (`npm run generate -w @tycoon/db`); no database connection needed.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
});
