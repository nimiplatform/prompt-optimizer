import { defineConfig } from 'vitest/config';

// Keep the MCP process independent of the repository's Web renderer root.
export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    maxWorkers: 1,
  },
});
