// 先を走る方式のメインスレッドの側。Worker（stream.worker.ts）と、トラックごとの読むだけのノードを組み、プロジェクトの変更を送る（memo/anticipate-stream.md）
import { findInstrument, migrateValues, nativeServer, type Clip, type FxSlot, type NativeServer } from 'wevocal-lib'
import { processorName } from 'wevocal-lib/stream'
import { prerollOf } from '../anticipate'
import { piecesFor } from '../dsp/pitch'
import { channelsFor, clipId, voicesOf } from '../mixer/mixer'
import type { Voice } from '../mixer/types'
import { controlEvents, noteEvents } from '../engine/midiEvents'
import { volumeSteps } from '../engine/params'
import { pitchedClips } from '../engine/samplerClips'
import { audible, bakedTracks, dbToGain, descendants, liveSlots, type Project, type Track } from '../project'
import type { StreamSlot } from './trackStream'
import { isHeavyWorkerFx, streamPrefix, workerFx } from './streamPrefix'
import type { ReaderControl, ReaderEvent, StreamEvent, StreamInstrument, StreamKid, StreamMessage } from './types'
import readerUrl from './stream.reader.worklet.ts?worker&url'

/** 再生位置を Worker に知らせる間隔（ミリ秒） */
const POS_EVERY = 50
/** 再生を始めてから、足りなかった知らせを数えない間（秒） */
const GRACE = 0.3
/** 足りない知らせ（約 0.25 秒ごと）がこの回数続いたら、このトラックはやめてノードで鳴らす（約 3 秒。少し足りないだけでは戻さない） */
const GIVE_UP = 12
/** 鳴らし始めてから、最初の分がこれより長く届かなければ（秒）、このトラックはやめてノードで鳴らす（助走が終わらないほど重いとき） */
const FIRST_LIMIT = 5

/** 自動のときの Worker の数（トラックを割り振る。1 つだと CPU のコアを 1 つしか使えず、重いトラックが 2 本あると足りなくなる）。画面と音の出力の分の 2 コアを残す */
const autoWorkers = () => Math.max(1, Math.min(16, (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 2) - 2))
/** まだ測っていないトラックの重さの見積もり（VST を含むか、ほかの processor だけか。計算にかかる時間 / 音の長さ） */
const GUESS_VST = 0.5
const GUESS_OTHER = 0.1

const loaded = new WeakMap<BaseAudioContext, Promise<void>>()
const loadReader = (ctx: BaseAudioContext) => {
  let p = loaded.get(ctx)
  if (!p) loaded.set(ctx, (p = ctx.audioWorklet.addModule(readerUrl)))
  return p
}

type Sources = Map<string, { source: string; assets: Record<string, unknown> }>

/** Worker で動かす FX の項目（先頭から streamPrefix 個）。外から足した processor か VST が 1 つもなければ null（組み込みの EQ だけならノードで十分） */
function streamSlots(t: Track, sampleRate: number): { slots: StreamSlot[]; sources: Sources } | null {
  const head = liveSlots(t).slice(0, streamPrefix(t))
  if (!head.some(isHeavyWorkerFx)) return null
  const sources: Sources = new Map()
  return { slots: slotsOf(head, sampleRate, sources), sources }
}

/** 音源を Worker で鳴らせるか（無いか、processor 方式の音源） */
const instrumentOk = (t: Track) => !t.instrument || !!findInstrument(t.instrument.plugin)?.pkg.processor

/** 子のトラックを Worker で計算できるか（FX が全部 Worker で動かせて、音源が processor 方式で、センドが無い） */
function kidOk(t: Track) {
  return instrumentOk(t) && !t.sends?.length && streamPrefix(t) === liveSlots(t).length
}

/** トラックの音源を Worker に送る形にする（ソースは sources に、サンプラーの音は used に集める）。フリーズしたトラックの音符は書き出した音に入っているので鳴らさない */
function instrumentOf(p: Project, t: Track, used: Map<number, Clip>, sources: Sources): StreamInstrument | null {
  const spec = t.instrument
  const plugin = spec && !bakedTracks(p).has(t.id) ? findInstrument(spec.plugin) : undefined
  if (!spec || !plugin?.pkg.processor) return null
  const key = `${plugin.manifest.id}@${plugin.manifest.version}@instrument`
  sources.set(key, { source: plugin.pkg.processor, assets: {} })
  const idOf = (c: Clip) => {
    used.set(clipId(c), c)
    return clipId(c)
  }
  const src = spec.sample ? p.sources.find((s) => s.id === spec.sample) : undefined
  return {
    key,
    name: processorName(plugin.manifest.id),
    values: spec.values,
    notes: noteEvents(p, t.id, -Infinity, Infinity, 0),
    controls: controlEvents(p, t.id, -Infinity, Infinity, 0),
    sample: src ? idOf(src.clip) : null,
    samples: Object.fromEntries(Object.entries(pitchedClips(p, t)).map(([pitch, c]) => [pitch, idOf(c)])),
  }
}

/** FX の項目を、Worker で動かす形にする（大きいものは sources に集める） */
function slotsOf(head: FxSlot[], sampleRate: number, sources: Sources): StreamSlot[] {
  const slots: StreamSlot[] = []
  for (const s of head) {
    const fx = workerFx(s)!
    // 大きいもの（wasm、dll、写し）はプラグインごとに 1 回だけ送る。項目には小さい値だけを持たせる
    sources.set(fx.key, { source: fx.source, assets: fx.assets() })
    slots.push({
      key: fx.key,
      name: fx.name,
      params: fx.manifest.params,
      values: migrateValues(fx.manifest, s.values),
      auto: s.auto,
      on: s.on,
      // offline: VST は途中を素通しにせず、最初に読み込みを済ませる（Worker なので画面は止まらない）
      options: { sampleRate, state: s.state, offline: true },
    })
  }
  return slots
}

/**
 * 先を走る方式にできるトラックか（音源、MIDI ブロックがなく、FX の列の先頭が wevocal の processor か VST。後ろの組み込みの FX などはノードで掛ける）。
 * 子のトラックがあれば、子も Worker で計算して親の声に混ぜる（子孫はどれも kidOk）
 */
export function streamable(p: Project, t: Track, sampleRate: number): boolean {
  return descendants(p, t).every(kidOk) && instrumentOk(t) && !!streamSlots(t, sampleRate)?.slots.length
}

/** トラックの声（曲の秒。起点 0）と、使う音のデータ */
function trackVoices(p: Project, t: Track, used: Map<number, Clip>): Voice[] {
  const sources = new Map(p.sources.map((s) => [s.id, s]))
  const out: Voice[] = []
  for (const b of p.blocks) {
    const source = sources.get(b.source)
    if (b.track !== t.id || b.mute || !source) continue
    const pieces = piecesFor(b, source)
    for (const pc of pieces) used.set(clipId(pc.clip), pc.clip)
    const env = volumeSteps(b.envelope ?? []).flatMap((pt) => [b.start + pt.t, dbToGain(pt.db)])
    out.push(...voicesOf(b, pieces, 0, dbToGain(b.gain), env))
  }
  return out
}

export class StreamHost {
  private readonly ctx: AudioContext
  /** Worker ごとの、送ったプラグインのソースと元の音（Worker が残っている間は送り直さない） */
  private readonly workers: { worker: Worker; sources: Map<string, boolean>; clips: Set<number> }[] = []
  /** トラックごとに測った重さ（Worker が知らせる。止めても覚えておき、次に再生するときの割り振りに使う） */
  private readonly loads = new Map<string, number>()
  /** トラックを受け持つ Worker の番号 */
  private readonly owner = new Map<string, number>()
  private readonly readers = new Map<string, AudioWorkletNode>()
  /** トラックごとに最後に送った値（同じなら送らない） */
  private readonly sent = new Map<string, { sig: string; states: string }>()
  private posTimer: ReturnType<typeof setInterval> | null = null
  /** begin ごとの番号（止めたあとに、前の再生の見張りが動かないように） */
  private session = 0
  private zero = 0
  /** 鳴らし始めた時刻（begin の前は Infinity。足りなかった知らせを数えない） */
  private startedAt = Infinity
  /** 再生を始めてから、最初の分が届いたトラック */
  private readyIds = new Set<string>()
  private onReady: (() => void) | null = null
  /** このトラックをやめて、ノードで鳴らす側に戻してほしい（作れなかった、間に合わなかった） */
  onGiveUp: ((id: string) => void) | null = null
  /** トラックの計算が再生に間に合っていない（測った重さが 1 を超えた）。トラックごとに 1 回だけ知らせる */
  onOverload: ((id: string) => void) | null = null
  private readonly overloaded = new Set<string>()
  /** プラグインが状態を保存したいとき（トラックの id、FX の項目の番号、base64） */
  onState: ((id: string, index: number, state: string) => void) | null = null

  constructor(ctx: AudioContext) {
    this.ctx = ctx
  }

  /** 全部の Worker に送る（再生、位置、止める） */
  private post(m: StreamMessage) {
    for (const w of this.workers) w.worker.postMessage(m)
  }

  /** ネイティブ版の、音の処理を呼ぶ窓口（調べる前は undefined、無ければ null） */
  private native: NativeServer | null | undefined = undefined

  /** Worker の数（設定。0 なら自動）。変えたら、次に再生を始めるときに作り直す */
  workerCount = 0

  private ensureWorker() {
    const want = this.workerCount > 0 ? this.workerCount : autoWorkers()
    if (this.workers.length === want) return
    // 数が変わった（止めているので受け持ちは無い）。作り直す
    for (const w of this.workers) w.worker.terminate()
    this.workers.length = 0
    this.owner.clear()
    for (let k = 0; k < want; k++) {
      const worker = new Worker(new URL('./stream.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e: MessageEvent<StreamEvent>) => {
        if (e.data.type === 'ready') {
          this.readyIds.add(e.data.id)
          this.onReady?.()
        } else if (e.data.type === 'state') this.onState?.(e.data.id, e.data.index, e.data.state)
        else if (e.data.type === 'load') {
          this.loads.set(e.data.id, e.data.load)
          if (e.data.load > 1 && !this.overloaded.has(e.data.id)) {
            this.overloaded.add(e.data.id)
            this.onOverload?.(e.data.id)
          }
        }
        else if (e.data.type === 'failed') {
          console.warn('anticipate (stream):', e.data.error)
          this.onGiveUp?.(e.data.id)
        }
      }
      worker.postMessage({ type: 'init', sampleRate: this.ctx.sampleRate, native: this.native } satisfies StreamMessage)
      this.workers.push({ worker, sources: new Map(), clips: new Set() })
    }
  }

  /** トラックの重さ（測ったものか、まだなら FX の列からの見積もり） */
  private loadOf(p: Project, id: string) {
    const known = this.loads.get(id)
    if (known !== undefined) return known
    const t = p.tracks.find((x) => x.id === id)
    const all = t ? [t, ...descendants(p, t)].flatMap(liveSlots) : []
    return all.some((s) => workerFx(s)?.manifest.format === 'vst') ? GUESS_VST : GUESS_OTHER
  }

  /** Worker ごとの、受け持っているトラックの重さの合計 */
  private sums(p: Project) {
    const sums = this.workers.map(() => 0)
    for (const [id, k] of this.owner) sums[k] += this.loadOf(p, id)
    return sums
  }

  /** トラックを受け持つ Worker（初めてなら、重さの合計がいちばん軽いものに割り振る） */
  private workerOf(p: Project, id: string) {
    let k = this.owner.get(id)
    if (k === undefined) {
      const sums = this.sums(p)
      k = sums.indexOf(Math.min(...sums))
      this.owner.set(id, k)
    }
    return this.workers[k]
  }

  /**
   * 曲の from 秒から作り始め（その前に余韻の長さだけ流す）、最初の分ができるまで（長くても wait ミリ秒）待つ。鳴らし始める時刻は begin で渡す。
   * ids は先を走る方式で鳴らしたいトラック。間に合わなかったトラックも外さず、届くまで無音で待つ（ノードに戻すと、重い VST が読み込みの間素通しになるため）
   */
  async prepare(p: Project, ids: string[], from: number, wait: number) {
    await loadReader(this.ctx)
    // ネイティブ版は、VST をネイティブ側で動かす（窓口の場所を Worker に渡す）
    if (this.native === undefined) this.native = await nativeServer()
    this.ensureWorker()
    // 重い順に割り振る（どの Worker も合計が偏らないように。止めたときに受け持ちは外してある）
    for (const id of [...ids].sort((a, b) => this.loadOf(p, b) - this.loadOf(p, a))) this.syncTrack(p, id, false)
    this.readyIds.clear()
    const done = new Promise<void>((resolve) => {
      this.onReady = () => this.ids.every((id) => this.readyIds.has(id)) && resolve()
      setTimeout(resolve, wait)
    })
    this.post({ type: 'play', frame: Math.round(from * this.ctx.sampleRate) })
    await done
    this.onReady = null
  }

  /** 鳴らし始める（zero は曲の 0 秒にあたる ctx の時刻）。読むだけのノードを、トラックの先に作った音の入口（cache）につなぐ */
  begin(zero: number, dest: (id: string) => AudioNode | null) {
    this.zero = zero
    this.startedAt = this.ctx.currentTime
    for (const [id, node] of this.readers) {
      const d = dest(id)
      if (d) node.connect(d)
      node.port.postMessage({ type: 'zero', zero } satisfies ReaderControl)
    }
    const session = ++this.session
    setTimeout(() => {
      if (session !== this.session) return
      for (const id of this.ids) if (!this.readyIds.has(id)) this.onGiveUp?.(id)
    }, FIRST_LIMIT * 1000)
    const send = () => this.post({ type: 'pos', frame: Math.round((this.ctx.currentTime - this.zero) * this.ctx.sampleRate) })
    send()
    this.posTimer = setInterval(send, POS_EVERY)
  }

  /** 再生中に変えたもの（音量、FX の値、波形ブロック）を送る。作ってある先は捨てて作り直す */
  update(p: Project) {
    for (const id of this.readers.keys()) this.syncTrack(p, id, true)
  }

  /** このトラックをやめる（ノードで鳴らす側に戻す） */
  remove(id: string) {
    const node = this.readers.get(id)
    node?.port.postMessage({ type: 'stop' } satisfies ReaderControl)
    node?.disconnect()
    this.readers.delete(id)
    this.sent.delete(id)
    const k = this.owner.get(id)
    if (k !== undefined) {
      this.workers[k].worker.postMessage({ type: 'remove', id } satisfies StreamMessage)
      this.owner.delete(id)
    }
  }

  /** 止める。Worker と processor は残す（次の再生で使い回す） */
  stop() {
    this.session++
    if (this.posTimer) clearInterval(this.posTimer)
    this.posTimer = null
    this.startedAt = Infinity
    this.post({ type: 'stop' })
    for (const id of [...this.readers.keys()]) this.remove(id)
  }

  get ids() {
    return [...this.readers.keys()]
  }

  private syncTrack(p: Project, id: string, smooth: boolean) {
    const t = p.tracks.find((x) => x.id === id)
    const made = t && trackPayload(p, t, this.ctx.sampleRate)
    if (!t || !made) return this.onGiveUp?.(id)
    const w = this.workerOf(p, id)
    sendAssets(w, made)
    const { gain, slots, voices, instrument, kids } = made
    // プラグインの状態は別に比べる（プラグインが知らせた状態が戻ってきただけで、作ってある先を捨てないように）
    const kidSig = (ks: StreamKid[]): unknown => ks.map((k) => [k.gain, k.pan, k.slots.map(({ options: _o, ...s }) => s), k.voices.map((v) => v.key + v.sig), k.instrument ?? null, kidSig(k.kids)])
    const sig = JSON.stringify([gain, slots.map(({ options: _o, ...s }) => s), voices.map((v) => v.key + v.sig), instrument, kidSig(kids)])
    const states = JSON.stringify(slots.map((s) => s.options.state ?? null))
    let port: MessagePort | undefined
    if (!this.readers.has(id)) {
      const node = new AudioWorkletNode(this.ctx, 'stream-reader', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
      const channel = new MessageChannel()
      node.port.postMessage({ type: 'connect', port: channel.port1, zero: this.zero } satisfies ReaderControl, [channel.port1])
      let lacking = 0
      node.port.onmessage = (_e: MessageEvent<ReaderEvent>) => {
        // 始めたばかりの足りなさは数えない。足りない知らせが続いたときだけ、ノードで鳴らす側に戻す（間が空けば数え直す）
        if (this.ctx.currentTime - this.startedAt <= GRACE) return
        const at = this.ctx.currentTime
        lacking = at - lastLack < 0.6 ? lacking + 1 : 1
        lastLack = at
        if (lacking >= GIVE_UP) this.onGiveUp?.(id)
      }
      let lastLack = -Infinity
      this.readers.set(id, node)
      port = channel.port2
    }
    const last = this.sent.get(id)
    if (!port && last?.sig === sig && last.states === states) return
    this.sent.set(id, { sig, states })
    w.worker.postMessage({ type: 'track', id, gain, slots, voices, instrument, kids, smooth, rewind: smooth && last?.sig !== sig, preroll: prerollOf(p, t), port } satisfies StreamMessage, port ? [port] : [])
  }
}

/** Worker に送るトラックの値と、送る大きいもの（プラグインのソース、音のデータ） */
interface TrackPayload {
  gain: number
  slots: StreamSlot[]
  voices: Voice[]
  instrument: StreamInstrument | null
  kids: StreamKid[]
  sources: Sources
  used: Map<number, Clip>
}

/** トラックを Worker で計算するための値（先頭の FX、声、音源、子）。先を走る方式にできなければ null */
function trackPayload(p: Project, t: Track, sampleRate: number): TrackPayload | null {
  const made = streamSlots(t, sampleRate)
  if (!made) return null
  const sources: Sources = new Map(made.sources)
  const used = new Map<number, Clip>()
  // 子のトラック（入れ子）。FX の大きいものは親と同じく 1 回だけ送る
  const kidsOf = (parent: Track): StreamKid[] =>
    p.tracks
      .filter((k) => k.parent === parent.id)
      .map((k) => ({ gain: audible(p, k) ? dbToGain(k.volume) * (k.invert ? -1 : 1) : 0, pan: k.pan, slots: slotsOf(liveSlots(k), sampleRate, sources), voices: trackVoices(p, k, used), instrument: instrumentOf(p, k, used, sources), kids: kidsOf(k) }))
  return {
    gain: audible(p, t) ? dbToGain(t.volume) * (t.invert ? -1 : 1) : 0,
    slots: made.slots,
    voices: trackVoices(p, t, used),
    kids: kidsOf(t),
    instrument: instrumentOf(p, t, used, sources),
    sources,
    used,
  }
}

interface WorkerSlot {
  worker: Worker
  sources: Map<string, boolean>
  clips: Set<number>
}

/** まだ送っていないプラグインのソースと音のデータを Worker に送る。VST の写しが後からできたら送り直す（Worker は写しだけを足す）。音のデータは共有のメモリで渡す */
function sendAssets(w: WorkerSlot, made: TrackPayload) {
  for (const [key, { source, assets }] of made.sources)
    if (!w.sources.has(key) || (!w.sources.get(key) && assets.snap)) {
      w.worker.postMessage({ type: 'source', key, source, assets } satisfies StreamMessage)
      w.sources.set(key, !!assets.snap)
    }
  for (const [cid, c] of made.used)
    if (!w.clips.has(cid)) {
      w.worker.postMessage({ type: 'clip', id: cid, sampleRate: c.sampleRate, channels: channelsFor(c) } satisfies StreamMessage)
      w.clips.add(cid)
    }
}

/**
 * 書き出し: トラックを曲の 0 秒から frames サンプルまで、専用の Worker で一気に計算する（先を走る方式と同じ計算。ネイティブ版ではネイティブの VST）。
 * 答えはトラックごとの左右の音（FX の列のうち Worker で掛けた分まで）
 */
export async function renderStreamed(p: Project, ids: string[], sampleRate: number, frames: number): Promise<Map<string, [Float32Array, Float32Array]>> {
  const native = await nativeServer()
  const worker = new Worker(new URL('./stream.worker.ts', import.meta.url), { type: 'module' })
  const w: WorkerSlot = { worker, sources: new Map(), clips: new Set() }
  const out = new Map<string, [Float32Array, Float32Array]>()
  try {
    worker.postMessage({ type: 'init', sampleRate, native } satisfies StreamMessage)
    const pending = new Set<string>()
    for (const id of ids) {
      const t = p.tracks.find((x) => x.id === id)
      const made = t && trackPayload(p, t, sampleRate)
      if (!made) continue
      sendAssets(w, made)
      const { gain, slots, voices, instrument, kids } = made
      worker.postMessage({ type: 'track', id, gain, slots, voices, instrument, kids, smooth: false, rewind: false, preroll: 0 } satisfies StreamMessage)
      worker.postMessage({ type: 'render', id, frames } satisfies StreamMessage)
      pending.add(id)
    }
    await new Promise<void>((resolve, reject) => {
      if (!pending.size) return resolve()
      worker.onmessage = (e: MessageEvent<StreamEvent>) => {
        const m = e.data
        if (m.type === 'rendered') {
          out.set(m.id, [m.L, m.R])
          pending.delete(m.id)
          if (!pending.size) resolve()
        } else if (m.type === 'failed') reject(new Error(m.error))
      }
      worker.onerror = (e) => reject(new Error(e.message))
    })
  } finally {
    worker.terminate()
  }
  return out
}