// 先を走る Worker。トラックごとに TrackStream を持ち、再生位置の AHEAD 先まで作り続けて、読むだけのノード（stream.reader.worklet.ts）へ送る（memo/anticipate-stream.md）
import { installScope, loadProcessorSource, QUANTUM, setNativeVst } from 'wevocal-lib/stream'
import type { ClipStore } from '../mixer/mixCore'
import { TrackStream } from './trackStream'
import type { ReaderMessage, StreamMessage } from './types'

/** 再生位置からこの先まで作っておく（秒）。Worker が少し止まっても足りなくならないように長めにする（編集は SAFE 先から作り直すので、長くしても遅れない） */
const AHEAD = 1.5
/** 編集したあと、作り直し始める位置の、再生位置からの余裕（秒。読む側に届くまでの分） */
const SAFE = 0.08
/** 1 回に送る長さ（サンプル。QUANTUM の倍数） */
let BLOCK = QUANTUM * 8
/** ネイティブ版の 1 回に送る長さ（ネイティブの VST の呼び出しは 1 回に約 3 ms かかるので、まとめて呼ぶ回数を減らす） */
const NATIVE_BLOCK = QUANTUM * 32
/** この長さ（秒）を作るごとに、重さ（計算にかかった時間 / 音の長さ）をメインに知らせる */
const LOAD_EVERY = 1

const scope = self as unknown as { postMessage(m: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<StreamMessage>) => void) | null }

let sampleRate = 48000
const clips: ClipStore = new Map()
/** 読み込んだプラグインと、その processor に渡す大きいもの */
const assets = new Map<string, Record<string, unknown>>()
interface Track {
  stream: TrackStream
  /** 読むだけのノードへの port（書き出しで一気に計算するトラックは null） */
  port: MessagePort | null
  /** 次に作る位置（曲のサンプル） */
  write: number
  /** ここより前は助走（作るが送らない）。再生を始めた位置 */
  discard: number
  /** 始める前に流す長さ（秒。FX の余韻の長さ） */
  preroll: number
  /** 再生を始めてから、最初の分を送ったか */
  ready: boolean
  /** 重さを測る間の、計算にかかった時間（ミリ秒）と作った長さ（サンプル） */
  ms: number
  frames: number
}
const tracks = new Map<string, Track>()
/** 再生位置（曲のサンプル）と、それを受け取った時刻（performance.now。間は時計で進める） */
let pos = 0
/** null の間は位置を進めない（再生が始まる前） */
let posAt: number | null = null
let playing = false
let timer: ReturnType<typeof setTimeout> | null = null

const now = () => pos + (posAt === null ? 0 : ((performance.now() - posAt) / 1000) * sampleRate)
const align = (f: number) => Math.floor(f / QUANTUM) * QUANTUM

/** 作ってある先を捨てて、再生位置の少し先から作り直す（編集したとき） */
function rewind(t: Track) {
  if (!playing) return
  const from = align(now() + SAFE * sampleRate)
  if (t.write <= from) return
  t.write = from
  t.port?.postMessage({ type: 'drop', from } satisfies ReaderMessage)
}

/** 計算にかかった時間を足し、LOAD_EVERY 秒分たまったら重さを知らせる（メインが、次に再生するときの Worker の割り振りに使う） */
function measure(id: string, t: Track, ms: number, frames: number) {
  t.ms += ms
  t.frames += frames
  if (t.frames < LOAD_EVERY * sampleRate) return
  scope.postMessage({ type: 'load', id, load: t.ms / ((t.frames / sampleRate) * 1000) })
  t.ms = 0
  t.frames = 0
}

/**
 * 再生位置の AHEAD 先まで作る。追いついたら少し待ってまた見る（助走の間は長めに回す）。
 * トラックを順に BLOCK ずつ作る（1 本を作り切ってから次へ進むと、前のトラックが重いとき、後ろのトラックが足りなくなる）
 */
function pump() {
  timer = null
  if (!playing) return
  const until = now() + AHEAD * sampleRate
  const started = performance.now()
  const budget = [...tracks.values()].some((t) => !t.ready) ? 100 : 20
  let qL = new Float32Array(BLOCK)
  let qR = new Float32Array(BLOCK)
  for (let more = true; more && performance.now() - started < budget; ) {
    more = false
    for (const [id, t] of tracks) {
      // 助走（プラグインの余韻などの状態を作る。送らない）
      if (t.write < t.discard) {
        const t0 = performance.now()
        const from = t.write
        const n = Math.min(t.discard, t.write + BLOCK) - t.write
        if (qL.length !== n) (qL = new Float32Array(n)), (qR = new Float32Array(n))
        t.stream.renderBlock(t.write, n, qL, qR)
        t.write += n
        measure(id, t, performance.now() - t0, t.write - from)
        more = true
        continue
      }
      // 遅れていれば、今の位置から（過ぎた所は作っても鳴らない）
      if (t.write < now()) t.write = align(now())
      if (t.write >= until) continue
      const L = new Float32Array(BLOCK)
      const R = new Float32Array(BLOCK)
      const t0 = performance.now()
      t.stream.renderBlock(t.write, BLOCK, L, R)
      measure(id, t, performance.now() - t0, BLOCK)
      t.port?.postMessage({ type: 'block', frame: t.write, L, R } satisfies ReaderMessage, [L.buffer, R.buffer])
      t.write += BLOCK
      more = true
      if (!t.ready) {
        t.ready = true
        // 最初の分を送った（メインは、これを待ってから鳴らし始める）
        scope.postMessage({ type: 'ready', id })
      }
    }
  }
  timer = setTimeout(pump, 10)
}

scope.onmessage = (e) => {
  const m = e.data
  if (m.type === 'init') {
    sampleRate = m.sampleRate
    installScope(sampleRate)
    setNativeVst(m.native ?? null)
    if (m.native) BLOCK = NATIVE_BLOCK
  } else if (m.type === 'source') {
    const had = assets.get(m.key)
    if (!had) {
      loadProcessorSource(m.source)
      assets.set(m.key, m.assets)
    } else if (m.assets.snap && !had.snap) assets.set(m.key, { ...had, snap: m.assets.snap })
  } else if (m.type === 'clip') clips.set(m.id, { sampleRate: m.sampleRate, channels: m.channels })
  else if (m.type === 'unclip') for (const id of m.ids) clips.delete(id)
  else if (m.type === 'track') {
    let t = tracks.get(m.id)
    if (!t) {
      const id = m.id
      t = { stream: new TrackStream(sampleRate, clips, assets), port: m.port ?? null, write: align(now()), discard: 0, preroll: m.preroll, ready: false, ms: 0, frames: 0 }
      t.stream.onState = (index, state) => scope.postMessage({ type: 'state', id, index, state })
      tracks.set(m.id, t)
    }
    t.preroll = m.preroll
    try {
      t.stream.setSlots(m.slots)
    } catch (err) {
      // processor を作れなかった（読み込めていない、例外）。メインに知らせて、ノードで鳴らす側に戻してもらう
      scope.postMessage({ type: 'failed', id: m.id, error: String(err) })
      tracks.delete(m.id)
      return
    }
    t.stream.setGain(m.gain)
    t.stream.setVoices(m.voices, now() / sampleRate, m.smooth)
    try {
      t.stream.setInstrument(m.instrument)
      t.stream.setKids(m.kids ?? [], now() / sampleRate, m.smooth)
    } catch (err) {
      scope.postMessage({ type: 'failed', id: m.id, error: String(err) })
      t.stream.dispose()
      tracks.delete(m.id)
      return
    }
    if (m.rewind) rewind(t)
  } else if (m.type === 'render') {
    // 書き出し: 0 から一気に計算する（再生の位置に合わせて待たない）
    const t = tracks.get(m.id)
    if (!t) return
    tracks.delete(m.id)
    const L = new Float32Array(m.frames)
    const R = new Float32Array(m.frames)
    const bl = new Float32Array(BLOCK)
    const br = new Float32Array(BLOCK)
    try {
      for (let f = 0; f < m.frames; f += BLOCK) {
        t.stream.renderBlock(f, BLOCK, bl, br)
        const n = Math.min(BLOCK, m.frames - f)
        L.set(bl.subarray(0, n), f)
        R.set(br.subarray(0, n), f)
      }
    } catch (err) {
      scope.postMessage({ type: 'failed', id: m.id, error: String(err) })
      return
    } finally {
      t.stream.dispose()
    }
    scope.postMessage({ type: 'rendered', id: m.id, L, R }, [L.buffer, R.buffer])
  } else if (m.type === 'remove') {
    tracks.get(m.id)?.stream.dispose()
    tracks.delete(m.id)
  }
  else if (m.type === 'play') {
    pos = m.frame
    posAt = null
    playing = true
    // 始めた位置の少し前（余韻の長さ）から流して、プラグインの状態を作ってから送る
    for (const t of tracks.values()) {
      t.discard = align(pos)
      t.write = Math.max(0, align(pos - t.preroll * sampleRate))
      t.ready = false
      t.ms = 0
      t.frames = 0
    }
    if (timer) clearTimeout(timer)
    pump()
  } else if (m.type === 'pos') {
    pos = m.frame
    posAt = performance.now()
  } else if (m.type === 'stop') {
    playing = false
    if (timer) clearTimeout(timer)
    timer = null
  }
}
