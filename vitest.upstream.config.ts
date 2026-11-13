import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['vendor/zcode/dynamic-workflow/tests/**/*.test.ts', 'vendor/zcode/dynamic-workflow-runtime/tests/**/*.test.ts'], testTimeout: 30000, pool: 'forks', maxWorkers: 4 } });
