// 先を走る Worker の中の、トラックの音源（processor 方式）。作る位置が飛んだら（再生の開始、編集での作り直し）、その位置から先の音符で processor を作り直す
import { ProcessorRunner, QUANTUM, setFrame } from 'wevocal-lib/stream'
import type { ControlEvent, NoteEvent } from 'wevocal-lib'
import type { ClipStore } from '../mixer/mixCore'
import type { StreamInstrument } from './types'

/** t 秒から先の音符（t より前に始まった音符は鳴らさない。ノードで鳴らすときと同じ） */
export function notesFrom(notes: NoteEvent[], t: number): NoteEvent[] {
  return notes.filter((n) => n.time >= t)
}

/** t 秒から先のコントロール。t より前の最後の値（サステイン、ピッチベンドの今の状態）は t の時刻に置く */
export function controlsFrom(controls: ControlEvent[], t: number): ControlEvent[] {
  const before = new Map<string, ControlEvent>()
  const after: ControlEvent[] = []
  for (const c of controls) {
    if (c.time >= t) after.push(c)
    else {
      const k = `${c.kind}:${c.cc}`
      const was = before.get(k)
      if (!was || was.time <= c.time) before.set(k, c)
    }
  }
  return [...[...before.values()].map((c) => ({ ...c, time: t })), ...after]
}

const ZERO = new Float32Array(QUANTUM)

export class InstrumentStream {
  private spec: StreamInstrument | null = null
  private runner: ProcessorRunner | null = null
  /** 音符などが変わり、次に作る位置で作り直す */
  private dirty = false
  /** 次に作るはずの位置（違えば飛んだので作り直す） */
  private expected = -1
  /** 作り直しが要る部分（音符、コントロール、音）の比べる値 */
  private sig = ''

  private readonly sampleRate: number
  private readonly clips: ClipStore

  constructor(sampleRate: number, clips: ClipStore) {
    this.sampleRate = sampleRate
    this.clips = clips
  }

  set(spec: StreamInstrument | null | undefined) {
    if (!spec) {
      this.dispose()
      this.spec = null
      return
    }
    const sig = JSON.stringify([spec.key, spec.notes, spec.controls, spec.sample, spec.samples])
    if (spec.key !== this.spec?.key) {
      // 作れるかをここで確かめる（作れなければ例外。呼んだ側がノードで鳴らす側に戻す）。音符は作る位置が決まってから渡す
      this.dispose()
      this.runner = new ProcessorRunner(spec.name, { sampleRate: this.sampleRate, events: [], controls: [], sample: null, samples: null })
    }
    if (sig !== this.sig) this.dirty = true
    this.sig = sig
    this.spec = spec
    if (this.runner) for (const [id, v] of Object.entries(spec.values)) this.runner.set(id, v)
  }

  /** frame からの 128 サンプルを L、R に足す */
  render(frame: number, L: Float32Array, R: Float32Array) {
    if (!this.spec) return
    if (!this.runner || this.dirty || frame !== this.expected) this.restart(frame)
    this.expected = frame + QUANTUM
    const runner = this.runner!
    setFrame(frame)
    runner.process(ZERO, ZERO)
    for (let i = 0; i < QUANTUM; i++) {
      L[i] += runner.outL[i]
      R[i] += runner.outR[i]
    }
  }

  private restart(frame: number) {
    const spec = this.spec!
    this.dispose()
    this.dirty = false
    const t = frame / this.sampleRate
    const data = (id: number | null) => {
      const c = id === null ? undefined : this.clips.get(id)
      return c ? { channels: c.channels, sampleRate: c.sampleRate } : null
    }
    const samples = Object.fromEntries(Object.entries(spec.samples).flatMap(([pitch, id]) => (data(id) ? [[pitch, data(id)]] : [])))
    setFrame(frame)
    this.runner = new ProcessorRunner(spec.name, { sampleRate: this.sampleRate, events: notesFrom(spec.notes, t), controls: controlsFrom(spec.controls, t), sample: data(spec.sample), samples: Object.keys(samples).length ? samples : null })
    for (const [id, v] of Object.entries(spec.values)) this.runner.set(id, v)
  }

  dispose() {
    if (!this.runner) return
    const port = this.runner.port
    port.postMessage({ __wevocalDispose: true })
    setTimeout(() => port.close(), 0)
    this.runner = null
  }
}
