// 組み込みのコーラスとアンサンブルの processor（wevocal-lib の ensembleProcessor.ts）を Worker のシムで回し、混ぜる量、左右の広がり、声の数がノードの形どおりかを確かめる
import { beforeAll, describe, expect, it } from 'vitest'
import { CHORUS_PROCESSOR_NAME, CHORUS_PROCESSOR_SOURCE, ENSEMBLE_PROCESSOR_NAME, ENSEMBLE_PROCESSOR_SOURCE } from 'wevocal-lib'
import { installScope, loadProcessorSource, ProcessorRunner, QUANTUM } from 'wevocal-lib/stream'

const SR = 48000

/** 左だけに 1 kHz の正弦波を入れ、0.5 秒後の 0.2 秒の左右の RMS を返す */
function rms(name: string, values: Record<string, number>) {
  const r = new ProcessorRunner(name, {})
  for (const [k, v] of Object.entries(values)) r.set(k, v)
  const blocks = Math.ceil((SR * 0.7) / QUANTUM)
  const from = Math.ceil((SR * 0.5) / QUANTUM)
  let l = 0, rr = 0, n = 0
  const x = new Float32Array(QUANTUM)
  const z = new Float32Array(QUANTUM)
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < QUANTUM; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * (b * QUANTUM + i)) / SR)
    r.process(x, z)
    if (b >= from) {
      for (let i = 0; i < QUANTUM; i++) {
        l += r.outL[i] ** 2
        rr += r.outR[i] ** 2
      }
      n += QUANTUM
    }
  }
  return { l: Math.sqrt(l / n), r: Math.sqrt(rr / n) }
}

describe('コーラスとアンサンブルの processor', () => {
  beforeAll(() => {
    installScope(SR)
    loadProcessorSource(CHORUS_PROCESSOR_SOURCE)
    loadProcessorSource(ENSEMBLE_PROCESSOR_SOURCE)
  })

  it('mix 0 なら原音のまま（右は無音）', () => {
    const o = rms(CHORUS_PROCESSOR_NAME, { mix: 0 })
    expect(o.l).toBeCloseTo(0.1 / Math.SQRT2, 3)
    expect(o.r).toBeLessThan(1e-6)
  })

  it('コーラスは左の声を右にも広げる（左だけの入力でも右に音が出る）', () => {
    const o = rms(CHORUS_PROCESSOR_NAME, { mix: 1, depth: 0 })
    expect(o.r).toBeGreaterThan(0.005)
  })

  it('アンサンブルは広がり 0 なら声が真ん中に重なり、右に原音の漏れが出ない', () => {
    const o = rms(ENSEMBLE_PROCESSOR_NAME, { mix: 1, spread: 0, depth: 0 })
    expect(o.r).toBeLessThan(1e-6)
    expect(o.l).toBeGreaterThan(0.01)
  })
})
