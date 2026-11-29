// 組み込みのディレイの processor（wevocal-lib の delayProcessor.ts）を Worker のシムで回し、遅れ、繰り返しの減り方、混ぜる量がノードの形どおりかを確かめる
import { beforeAll, describe, expect, it } from 'vitest'
import { DELAY_PROCESSOR_NAME, DELAY_PROCESSOR_SOURCE } from 'wevocal-lib'
import { installScope, loadProcessorSource, ProcessorRunner, QUANTUM } from 'wevocal-lib/stream'

const SR = 48000

/** 先頭に 1 サンプルのインパルスを入れて、n サンプル分の出力（左）を返す */
function impulse(values: Record<string, number>, n: number) {
  const r = new ProcessorRunner(DELAY_PROCESSOR_NAME, {})
  for (const [k, v] of Object.entries(values)) r.set(k, v)
  const out: number[] = []
  const buf = new Float32Array(QUANTUM)
  for (let b = 0; out.length < n; b++) {
    buf.fill(0)
    if (b === 0) buf[0] = 1
    r.process(buf, buf)
    out.push(...r.outL)
  }
  return out.slice(0, n)
}

describe('ディレイの processor', () => {
  beforeAll(() => {
    installScope(SR)
    loadProcessorSource(DELAY_PROCESSOR_SOURCE)
  })

  it('原音は 1 - mix、遅れた音は time ms あとに出る', () => {
    const o = impulse({ time: 100, feedback: 0, tone: 20000, mix: 0.5 }, SR / 2)
    expect(o[0]).toBeCloseTo(0.5, 5)
    // 遅れた音の山は 100 ms（4800 サンプル）の近く
    const peak = o.slice(1).reduce((best, v, i) => (Math.abs(v) > Math.abs(o[best]) ? i + 1 : best), 1)
    expect(Math.abs(peak - 4800)).toBeLessThan(5)
    // フィードバック 0 なら 2 回目は無い
    expect(Math.max(...o.slice(9000).map(Math.abs))).toBeLessThan(1e-3)
  })

  it('繰り返しはフィードバックの割合で小さくなる', () => {
    const o = impulse({ time: 50, feedback: 0.5, tone: 20000, mix: 1 }, SR / 4)
    const energy = (from: number) => o.slice(from - 200, from + 200).reduce((a, v) => a + v * v, 0)
    // 1 回目（2400）と 2 回目（4800）の大きさの比が約 0.5（エネルギーで 0.25）
    expect(energy(4800) / energy(2400)).toBeCloseTo(0.25, 1)
  })

  it('mix 0 なら原音のまま', () => {
    const o = impulse({ time: 100, feedback: 0.5, mix: 0 }, SR / 4)
    expect(o[0]).toBeCloseTo(1, 5)
    expect(Math.max(...o.slice(1).map(Math.abs))).toBeLessThan(1e-6)
  })
})
