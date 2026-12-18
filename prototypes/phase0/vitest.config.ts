// Phase 0 の試作のテスト。Z80-Lens の純粋な層（src/core・src/loader）を、ソースのまま import する
// （`@z80-lens/core` → external/z80-lens/src/core。external/z80-lens は scripts/link-z80-lens.sh が作る）。
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const z80LensSrc = fileURLToPath(new URL('./external/z80-lens/src/', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [{ find: /^@z80-lens\/(.*)$/, replacement: `${z80LensSrc}$1` }],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
