// 先を走る Worker の中の、1 本のトラックの計算（声を足す → 音量 → processor の列）。128 サンプルずつ、曲の時刻で進める。Web Audio を知らない（memo/anticipate-stream.md）
import { autoValueAt, clampParam, NativeVst, nativeVstEnabled, ProcessorRunner, QUANTUM, SMOOTH, setFrame } from 'wevocal-lib/stream'
import type { ParamDef } from 'wevocal-lib'
import { mixInto, nextVoices, type ClipStore, type Live } from '../mixer/mixCore'
import type { Voice } from '../mixer/types'
import { InstrumentStream } from './streamInstrument'
import type { StreamInstrument, StreamKid } from './types'

/** ネイティブ側の VST の 1 回の処理の長さ（プラグインに伝えるブロックの大きさ。長く送ったときはネイティブ側で分ける） */
const NATIVE_BLOCK = 1024

/** processor の列の 1 項目（メインスレッドが FX の項目から作って送る） */
export interface StreamSlot {
  /** 読み込んだソースの見分け（同じなら processor を作り直さない） */
  key: string
  /** registerProcessor の名前 */
  name: string
  params: ParamDef[]
  values: Record<string, number>
  auto?: Record<string, { t: number; v: number }[]>
  on: boolean
  options: Record<string, unknown>
}

/** 1 つの項目の、動かしている processor と、つまみとオンオフの今の値（ならすため） */
interface Stage {
  slot: StreamSlot
  /** processor（ネイティブで動かす VST では null） */
  runner: ProcessorRunner | null
  /** ネイティブ版で、ネイティブ側で動かす VST */
  native: NativeVst | null
  /** つまみの今の値（ならした後） */
  cur: Map<string, number>
  /** 素通しとの混ぜ具合（1 でオン） */
  mix: number
  /** プラグインの状態（つまみ以外）の、知っている最後の値（同じなら渡さない） */
  state?: string
}

export class TrackStream {
  readonly sampleRate: number
  private live: Live[] = []
  private stages: Stage[] = []
  private gain = 1
  private gainCur: number | null = null
  /** ならしの 1 サンプルあたりの係数（setTargetAtTime と同じ形） */
  private readonly k: number
  private L = new Float32Array(QUANTUM)
  private R = new Float32Array(QUANTUM)

  private readonly clips: ClipStore
  /** プラグインごとの、processor に渡す大きいもの（key → wasm など） */
  private readonly assets: ReadonlyMap<string, Record<string, unknown>>
  /** プラグインが状態を保存したいとき（項目の番号、base64）。メインの FX の項目に入れてもらう */
  onState: ((index: number, state: string) => void) | null = null

  /** トラックの音源（あれば声と一緒に足す） */
  private readonly inst: InstrumentStream

  constructor(sampleRate: number, clips: ClipStore, assets: ReadonlyMap<string, Record<string, unknown>> = new Map()) {
    this.sampleRate = sampleRate
    this.clips = clips
    this.assets = assets
    this.k = 1 - Math.exp(-1 / (SMOOTH * sampleRate))
    this.inst = new InstrumentStream(sampleRate, clips)
  }

  /** 音源（無ければ null） */
  setInstrument(spec: StreamInstrument | null | undefined) {
    this.inst.set(spec)
  }

  /** 声を差し替える（時刻は曲の秒）。smooth なら、途中から始まる声をフェードインする */
  setVoices(voices: Voice[], now: number, smooth: boolean) {
    this.live = nextVoices(this.live, voices, now, smooth)
  }

  /** 子のトラック（親の声に混ぜてから、親の音量と FX を掛ける）。同じ並びの子は作り直さない */
  private kids: { stream: TrackStream; pan: number; L: Float32Array; R: Float32Array }[] = []
  setKids(specs: StreamKid[], now: number, smooth: boolean) {
    while (this.kids.length > specs.length) this.kids.pop()!.stream.dispose()
    specs.forEach((k, i) => {
      if (!this.kids[i]) this.kids[i] = { stream: new TrackStream(this.sampleRate, this.clips, this.assets), pan: 0, L: new Float32Array(0), R: new Float32Array(0) }
      const kid = this.kids[i]
      kid.pan = k.pan
      kid.stream.setSlots(k.slots)
      kid.stream.setGain(k.gain)
      kid.stream.setVoices(k.voices, now, smooth)
      kid.stream.setInstrument(k.instrument)
      kid.stream.setKids(k.kids, now, smooth)
    })
  }

  /** 音量（線形。位相の反転は負の値） */
  setGain(g: number) {
    this.gain = g
  }

  /** processor の列。同じ並び（key）の項目は processor を残し、値だけ変える */
  setSlots(slots: StreamSlot[]) {
    const same = slots.length === this.stages.length && slots.every((s, i) => s.key === this.stages[i].slot.key)
    if (same) {
      slots.forEach((s, i) => {
        const st = this.stages[i]
        // オフからオンに戻したとき、止まって素通しになっていた VST に読み込み直させる（ノードで鳴らすときと同じ）
        if (s.on && !st.slot.on) st.runner?.port.postMessage({ __wevocalRetry: true })
        st.slot = s
        // 元に戻すなどで状態が変わったら、プラグインに渡す（プラグインが知らせた値が戻ってきただけなら渡さない）
        const state = s.options.state as string | undefined
        if (state !== st.state) {
          st.state = state
          st.runner?.port.postMessage({ __wevocalSetState: state })
          if (state) st.native?.setState(state)
        }
      })
      return
    }
    this.dispose()
    this.stages = slots.map((slot) => {
      const assets = this.assets.get(slot.key)
      const state = slot.options.state as string | undefined
      const native = this.openNative(slot, assets, state)
      const st: Stage = { slot, runner: native ? null : new ProcessorRunner(slot.name, { ...assets, ...slot.options }), native, cur: new Map(), mix: slot.on ? 1 : 0, state }
      if (!st.runner) return st
      st.runner.port.onmessage =(e: MessageEvent<{ __wevocalState?: unknown; __wevocalError?: unknown }>) => {
        // processor の中で止まった理由（VST の対応していない命令など）。素通しになっている
        if (e.data?.__wevocalError) console.warn(`plugin ${slot.name}:`, e.data.__wevocalError)
        const state = e.data?.__wevocalState
        const index = this.stages.indexOf(st)
        if (typeof state !== 'string' || index < 0) return
        st.state = state
        this.onState?.(index, state)
      }
      return st
    })
  }

  /** ネイティブ版で、VST（DLL のある項目）をネイティブ側で開く。開けなければ（VST3、32 ビットなど）null でエミュレーターに任せる */
  private openNative(slot: StreamSlot, assets: Record<string, unknown> | undefined, state: string | undefined): NativeVst | null {
    const dll = assets?.dll
    if (!nativeVstEnabled() || !(dll instanceof ArrayBuffer)) return null
    try {
      return new NativeVst(dll, `${slot.key.replace(/[^\w.-]/g, '_')}.dll`, this.sampleRate, NATIVE_BLOCK, state)
    } catch (e) {
      console.warn(`plugin ${slot.name}: native`, e)
      return null
    }
  }

  /** processor を外す（VST は Worker の中の置き場に戻り、次に作る processor が使い回す） */
  dispose() {
    for (const st of this.stages) {
      st.native?.close()
      if (!st.runner) continue
      st.runner.port.postMessage({ __wevocalDispose: true })
      // 外す知らせが届いてから閉じる
      const port = st.runner.port
      setTimeout(() => port.close(), 0)
    }
    this.stages = []
    this.inst.dispose()
    for (const k of this.kids) k.stream.dispose()
    this.kids = []
  }

  /** 曲のサンプル位置 frame からの 128 サンプルを作る（out は左右。上書きする） */
  render(frame: number, outL: Float32Array, outR: Float32Array) {
    this.renderBlock(frame, QUANTUM, outL, outR)
  }

  /**
   * frame からの n サンプル（QUANTUM の倍数）を作る。声、音源、子を足して音量を掛けたあと、FX の項目を 1 つずつブロック全体に通す
   * （ネイティブの VST はブロックを一度に送る。processor は 128 サンプルずつ回す）
   */
  renderBlock(frame: number, n: number, outL: Float32Array, outR: Float32Array) {
    if (this.L.length !== n) {
      this.L = new Float32Array(n)
      this.R = new Float32Array(n)
    }
    const L = this.L
    const R = this.R
    L.fill(0)
    R.fill(0)
    mixInto(this.live, this.clips, frame / this.sampleRate, this.sampleRate, L, R, 0)
    for (let q = 0; q < n; q += QUANTUM) this.inst.render(frame + q, L.subarray(q, q + QUANTUM), R.subarray(q, q + QUANTUM))
    // 子のトラック（子の音量と FX を掛けた音に、StereoPannerNode と同じ式でパンを掛けて足す）
    for (const k of this.kids) {
      if (k.L.length !== n) {
        k.L = new Float32Array(n)
        k.R = new Float32Array(n)
      }
      k.stream.renderBlock(frame, n, k.L, k.R)
      const x = ((k.pan <= 0 ? k.pan + 1 : k.pan) * Math.PI) / 2
      const gl = Math.cos(x)
      const gr = Math.sin(x)
      for (let i = 0; i < n; i++) {
        const l = k.L[i]
        const r = k.R[i]
        L[i] += k.pan <= 0 ? l + r * gl : l * gl
        R[i] += k.pan <= 0 ? r * gr : r + l * gr
      }
    }
    // 音量（変わったら、ならす）
    let g = this.gainCur ?? this.gain
    for (let i = 0; i < n; i++) {
      g += (this.gain - g) * (this.gainCur === null ? 1 : this.k)
      L[i] *= g
      R[i] *= g
    }
    this.gainCur = g
    for (const st of this.stages) {
      if (st.native) this.runNative(st, frame, L, R)
      else
        for (let q = 0; q < n; q += QUANTUM) {
          setFrame(frame + q)
          this.runStage(st, (frame + q) / this.sampleRate, L.subarray(q, q + QUANTUM), R.subarray(q, q + QUANTUM))
        }
    }
    outL.set(L)
    outR.set(R)
  }

  /** 項目のつまみの、時刻 t の値（オートメーションを含む） */
  private want(st: Stage, t: number, p: StreamSlot['params'][number]) {
    return clampParam(p, autoValueAt(st.slot.auto?.[p.id], t, st.slot.values[p.id] ?? p.default, !!p.choices))
  }

  /** オンとオフの切り替えを、素通しと混ぜてならす（from は処理する前の音の写し） */
  private crossfade(st: Stage, L: Float32Array, R: Float32Array, fromL: Float32Array, fromR: Float32Array) {
    const target = st.slot.on ? 1 : 0
    let m = st.mix
    if (m === 1 && target === 1) return
    for (let i = 0; i < L.length; i++) {
      m += (target - m) * this.k
      L[i] = L[i] * m + fromL[i] * (1 - m)
      R[i] = R[i] * m + fromR[i] * (1 - m)
    }
    st.mix = m
  }

  /** ネイティブ側の VST に、ブロック全体を一度に通す（つまみはブロックの頭の値。ならさない） */
  private runNative(st: Stage, frame: number, L: Float32Array, R: Float32Array) {
    if (!st.slot.on && st.mix < 1e-4) {
      st.mix = 0
      return
    }
    const t = frame / this.sampleRate
    const values = st.slot.params.map((p) => this.want(st, t, p))
    const fromL = L.slice()
    const fromR = R.slice()
    st.native!.process(L, R, values)
    this.crossfade(st, L, R, fromL, fromR)
  }

  /** 1 つの項目を 128 サンプル通す。オフは素通し（切り替えは SMOOTH でならす）、下げ終わったら processor を止める */
  private runStage(st: Stage, t: number, L: Float32Array, R: Float32Array) {
    const runner = st.runner!
    if (!st.slot.on && st.mix < 1e-4) {
      st.mix = 0
      return
    }
    const ramps: Record<string, Float32Array> = {}
    for (const p of st.slot.params) {
      const want = this.want(st, t, p)
      const was = st.cur.get(p.id)
      // 最初はならさずにそのまま。ほぼ同じなら一定の値で渡す
      if (was === undefined || p.choices || Math.abs(want - was) < 1e-6 * (Math.abs(want) + 1)) {
        st.cur.set(p.id, want)
        runner.set(p.id, want)
        continue
      }
      const r = new Float32Array(QUANTUM)
      let v = was
      for (let i = 0; i < QUANTUM; i++) r[i] = v += (want - v) * this.k
      st.cur.set(p.id, v)
      runner.set(p.id, v)
      ramps[p.id] = r
    }
    runner.process(L, R, ramps)
    const outL = runner.outL.slice()
    const outR = runner.outR.slice()
    this.crossfade(st, outL, outR, L, R)
    L.set(outL)
    R.set(outR)
  }
}