// streamInstrument.ts のテスト（標準のシンセを Worker の代わりのスコープで鳴らす）
import { beforeAll, describe, expect, it } from 'vitest'
import { STANDARD_INSTRUMENTS } from 'wevocal-lib'
import { installScope, loadProcessorSource, processorName, QUANTUM } from 'wevocal-lib/stream'
import { controlsFrom, InstrumentStream, notesFrom } from './streamInstrument'
import type { StreamInstrument } from './types'

const SR = 48000
const synth = STANDARD_INSTRUMENTS[0]
const spec = (o: Partial<StreamInstrument> = {}): StreamInstrument => ({
  key: 'synth',
  name: processorName(synth.manifest.id),
  values: {},
  notes: [{ time: 0.01, dur: 0.5, pitch: 60, vel: 1 }],
  controls: [],
  sample: null,
  samples: {},
  ...o,
})
/** frame から n 回分を作り、絶対値の最大を返す */
const peak = (s: InstrumentStream, frame: number, n: number) => {
  let max = 0
  for (let k = 0; k < n; k++) {
    const L = new Float32Array(QUANTUM)
    const R = new Float32Array(QUANTUM)
    s.render(frame + k * QUANTUM, L, R)
    for (const x of L) max = Math.max(max, Math.abs(x))
  }
  return max
}

describe('notesFrom と controlsFrom', () => {
  it('その時刻より前に始まった音符は除く', () => {
    const notes = [{ time: 0, dur: 2, pitch: 60, vel: 1 }, { time: 1, dur: 1, pitch: 62, vel: 1 }]
    expect(notesFrom(notes, 0.5).map((n) => n.pitch)).toEqual([62])
  })

  it('前の最後の値をその時刻に置く', () => {
    const c = [
      { time: 0, kind: 'cc' as const, cc: 64, value: 1 },
      { time: 0.2, kind: 'cc' as const, cc: 64, value: 0 },
      { time: 0.3, kind: 'bend' as const, cc: 0, value: 0.5 },
      { time: 2, kind: 'cc' as const, cc: 64, value: 1 },
    ]
    expect(controlsFrom(c, 1)).toEqual([
      { time: 1, kind: 'cc', cc: 64, value: 0 },
      { time: 1, kind: 'bend', cc: 0, value: 0.5 },
      { time: 2, kind: 'cc', cc: 64, value: 1 },
    ])
  })
})

describe('InstrumentStream', () => {
  beforeAll(() => {
    installScope(SR)
    loadProcessorSource(synth.pkg.processor)
  })

  it('音符の時刻に鳴る', () => {
    const s = new InstrumentStream(SR, new Map())
    s.set(spec())
    expect(peak(s, 0, 3)).toBe(0)
    expect(peak(s, 3 * QUANTUM, 20)).toBeGreaterThan(0.01)
  })

  it('飛んだ位置からは、その先の音符で作り直す', () => {
    const s = new InstrumentStream(SR, new Map())
    s.set(spec({ notes: [{ time: 0.01, dur: 0.05, pitch: 60, vel: 1 }, { time: 1, dur: 0.5, pitch: 64, vel: 1 }] }))
    expect(peak(s, 0, 20)).toBeGreaterThan(0.01)
    // 0.5 秒に飛ぶ: 前の音符は鳴らさず、1 秒の音符までは無音
    const at = Math.round(0.5 * SR / QUANTUM) * QUANTUM
    expect(peak(s, at, 100)).toBe(0)
    expect(peak(s, Math.round(1 * SR / QUANTUM) * QUANTUM, 20)).toBeGreaterThan(0.01)
  })

  it('音符が変わったら作り直す', () => {
    const s = new InstrumentStream(SR, new Map())
    s.set(spec({ notes: [] }))
    expect(peak(s, 0, 20)).toBe(0)
    s.set(spec({ notes: [{ time: 0.06, dur: 0.5, pitch: 60, vel: 1 }] }))
    expect(peak(s, 20 * QUANTUM, 30)).toBeGreaterThan(0.01)
  })

  it('読み込まれていない音源は作るときに例外になる', () => {
    const s = new InstrumentStream(SR, new Map())
    expect(() => s.set(spec({ key: 'x', name: 'missing' }))).toThrow()
  })
})
