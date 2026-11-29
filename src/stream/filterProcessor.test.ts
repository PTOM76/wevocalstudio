// 組み込みのフィルターの processor（wevocal-lib の filterProcessor.ts）を Worker のシムで回し、BiquadFilterNode の仕様どおりの大きさになるかを確かめる
import { beforeAll, describe, expect, it } from 'vitest'
import { FILTER_PROCESSOR_NAME, FILTER_PROCESSOR_SOURCE } from 'wevocal-lib'
import { installScope, loadProcessorSource, ProcessorRunner, QUANTUM } from 'wevocal-lib/stream'

const SR = 48000

/** f Hz の正弦波を通し、最後の 0.1 秒の振幅の比（dB）を返す */
function gainAt(values: Record<string, number>, f: number) {
  const r = new ProcessorRunner(FILTER_PROCESSOR_NAME, {})
  for (const [k, v] of Object.entries(values)) r.set(k, v)
  const blocks = Math.ceil((SR * 0.5) / QUANTUM)
  const tail = Math.ceil((SR * 0.1) / QUANTUM)
  let peak = 0
  const buf = new Float32Array(QUANTUM)
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < QUANTUM; i++) buf[i] = 0.1 * Math.sin((2 * Math.PI * f * (b * QUANTUM + i)) / SR)
    r.process(buf, buf)
    if (b >= blocks - tail) for (const v of r.outL) peak = Math.max(peak, Math.abs(v))
  }
  return 20 * Math.log10(peak / 0.1)
}

describe('フィルターの processor', () => {
  beforeAll(() => {
    installScope(SR)
    loadProcessorSource(FILTER_PROCESSOR_SOURCE)
  })

  it('ローパスは通る帯域で変わらず、遮断周波数で Q の dB だけ大きく、1 オクターブ上では約 12 dB 下がる', () => {
    const lp = { type: 1, freq: 1000, q: 0.71 }
    expect(Math.abs(gainAt(lp, 50))).toBeLessThan(0.1)
    expect(gainAt(lp, 1000)).toBeCloseTo(0.71, 1)
    expect(gainAt(lp, 8000)).toBeLessThan(-30)
  })

  it('ハイパスは低域を削る', () => {
    expect(gainAt({ type: 0, freq: 1000, q: 0.71 }, 100)).toBeLessThan(-35)
    expect(Math.abs(gainAt({ type: 0, freq: 1000, q: 0.71 }, 15000))).toBeLessThan(0.1)
  })

  it('バンドパスは中心で 0 dB、ノッチは中心を消す', () => {
    expect(gainAt({ type: 2, freq: 1000, q: 2 }, 1000)).toBeCloseTo(0, 1)
    expect(gainAt({ type: 3, freq: 1000, q: 2 }, 1000)).toBeLessThan(-40)
  })

  it('24 dB/oct は 2 段なので、遮断周波数での変化が 2 倍になる', () => {
    expect(gainAt({ type: 1, freq: 1000, q: 0.71, slope: 1 }, 1000)).toBeCloseTo(1.42, 1)
  })
})
