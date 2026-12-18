// 1e: lrexos の側から Z80-Lens の core をソースのまま使えるか（連携方式の疎通）。
import { describe, expect, it } from 'vitest';
import { Board, runBatch } from '@z80-lens/core';
import { parseIntelHex } from '@z80-lens/loader';

describe('1e: Z80-Lens の core をソースのまま import する', () => {
  it('CP/M モードのボード（全域 RAM）で、手で組んだプログラムが UART へ出力する', () => {
    const board = new Board({ mode: 'cpm' });
    // LD A,'L' / OUT (0x00),A / HALT を 0x0000 から
    board.loadProgram({ segments: [{ address: 0x0000, bytes: [0x3E, 0x4C, 0xD3, 0x00, 0x76] }], entry: 0 });
    const summary = runBatch(board, { maxSteps: 10 });
    expect(summary.stopReason).toBe('halted');
    expect(String.fromCharCode(...board.uart.takeOutput())).toBe('L');
  });

  it('Intel HEX の読み込み（src/loader）も使える', () => {
    const result = parseIntelHex(':03000000C3000139\n:00000001FF\n');
    expect(result.ok).toBe(true);
  });

  it('ポート 0x40〜0x4F は、CP/M モードのボードで空いている（試作のデバイスを付けられる）', () => {
    const board = new Board({ mode: 'cpm' });
    const ports = Array.from({ length: 16 }, (_, index) => 0x40 + index);
    expect(() => board.io.attach(ports, { read: () => 0x00 })).not.toThrow();
  });
});
