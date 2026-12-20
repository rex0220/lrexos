// make apps・make test-apps が作った C のアプリ（docs/architecture.md の AD-29。Phase 3 Step 3）。
//
// LRX は build/<置き場所>/<名前>.lrx、記号の一覧はリンクの出力の build/link/<置き場所>/<名前>.noi から読む。
// npm test の前の make all test-apps が作る（package.json の pretest）。
import { readFileSync } from 'node:fs';
import { readNoi } from './machine';

const ROOT = new URL('../../', import.meta.url);

export interface CApp {
  readonly name: string;
  /** LRX のファイルの中身。 */
  readonly lrx: Uint8Array;
  /** 記号の一覧（名前 → 番地）。 */
  readonly symbols: ReadonlyMap<string, number>;
  /** 記号の番地。無ければ失敗にする。 */
  symbol(name: string): number;
}

/** 置き場所（bin は外部コマンド、test-apps は確認用のアプリ）と名前から、アプリを読む。 */
export function cApp(place: 'bin' | 'test-apps', name: string): CApp {
  const lrx = new Uint8Array(readFileSync(new URL(`build/${place}/${name}.lrx`, ROOT)));
  const symbols = readNoi(new URL(`build/link/${place}/${name}.noi`, ROOT));
  return {
    name,
    lrx,
    symbols,
    symbol(symbolName: string): number {
      const address = symbols.get(symbolName);
      if (address === undefined) {
        throw new Error(`${name}: no symbol ${symbolName}`);
      }
      return address;
    },
  };
}
