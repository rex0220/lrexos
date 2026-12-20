// lrexos のテスト（Z80 の実行テストと、道具のテスト）。
// Z80-Lens の純粋な層（src/core・src/loader・src/hostfs）を、ソースのまま import する
// （`@z80-lens/core` → external/z80-lens/src/core。external/z80-lens は `make link` が作る。要件 REL-03）。
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const z80LensSrc = fileURLToPath(new URL('./external/z80-lens/src/', import.meta.url));

export default defineConfig({
  resolve: {
    alias: [{ find: /^@z80-lens\/(.*)$/, replacement: `${z80LensSrc}$1` }],
  },
  test: {
    environment: 'node',
    include: ['tests/z80/**/*.test.ts', 'tests/tools/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
