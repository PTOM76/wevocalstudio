// 作業の自動保存と復元（IndexedDB。開いているタブすべて）。元の音は書き換えないので 1 回だけ書き、トラックと波形ブロックは変わるたびに書く。書き込みは Worker
import type { Clip } from 'wevocal-lib'
import { DEFAULT_TEMPO, fillBlock, fillMidi, fillTrack, newProject, type MidiBlock, type Project, type Source } from '../project'
import { slotKey } from 'pevenmui/web'
import { readAudioAt } from './audioRef'
import { markActivity } from 'pevenmui/debug'
import type { AutosaveMessage, AutosaveReply } from './autosaveWorker'

// キーはウィンドウごとに分ける（PevenMUI の windowSlot。枠 0 は前と同じキー）
const metaKey = () => slotKey('autosave:meta')
const sourceKey = (id: string) => slotKey(`autosave:source:${id}`)
/** 一度に Worker に渡す大きさ（サンプル数。4 MB） */
const CHUNK = 1 << 20

/** 自動保存の形式の版（プロジェクトファイルの VERSION と同じく、形を変えたら上げる） */
const FORMAT = 3

/** タブ 1 つ分 */
interface TabMeta {
  fileName: string
  /** `path` のあるものは音声を書かず、そのファイルから読み直す（設定の referenceAudio）。見つからなければ `channels` と `frames` で無音を置く */
  sources: { id: string; name: string; sampleRate: number; path?: string; handle?: string; channels?: number; frames?: number }[]
  tempo?: Project['tempo']
  markers?: Project['markers']
  master: Project['master']
  tracks: Project['tracks']
  blocks: Project['blocks']
  midi?: Project['midi']
  end?: number
}

/** 版 2 までは、タブ 1 つ分をそのまま書いていた */
type Meta = { formatVersion: 3; active: number; tabs: TabMeta[] } | (TabMeta & { formatVersion?: 1 | 2 })
const tabsOf = (m: Meta): { tabs: TabMeta[]; active: number } => ('tabs' in m ? m : { tabs: [m], active: 0 })

export interface SavedTab {
  project: Project
  fileName: string
}

let worker: Worker | null = null
/** 指定したフォルダーにも写すか（Worker を作り直したときにも伝える） */
let folderOn = false
const waiting = new Map<number, (r: AutosaveReply) => void>()
let nextId = 1
function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./autosaveWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<AutosaveReply>) => {
      waiting.get(e.data.id)?.(e.data)
      waiting.delete(e.data.id)
    }
    if (folderOn) worker.postMessage({ type: 'folder', on: true } satisfies AutosaveMessage)
  }
  return worker
}
const send = (m: AutosaveMessage, transfer: Transferable[] = []) => getWorker().postMessage(m, transfer)

/** 自動保存を、指定したフォルダーにも写すか（設定の「指定したフォルダーに保存する」。dataFolder.ts） */
export function setAutosaveFolder(on: boolean, resync = false) {
  folderOn = on
  if (on && resync) {
    send({ type: 'folder', on: false })
    send({ type: 'folder', on: true })
  } else {
    send({ type: 'folder', on })
  }
}

function get<T>(key: string): Promise<T | undefined> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    waiting.set(id, (r) => (r.error ? reject(new Error(r.error)) : resolve(r.value as T | undefined)))
    send({ type: 'get', key, id })
  })
}

function getMany<T>(keys: string[]): Promise<(T | undefined)[]> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    waiting.set(id, (r) => {
      if (r.error) reject(new Error(r.error))
      else if (r.values) resolve(r.values as (T | undefined)[])
      else reject(new Error('Autosave worker returned no values'))
    })
    send({ type: 'getMany', keys, id })
  })
}

/** ブラウザが空くまで待つ（画面の操作を先にする） */
const idle = () => new Promise<void>((r) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(() => r(), { timeout: 500 }) : setTimeout(r, 0)))

/** 書いた元の音（同じものを何度も書かない） */
const written = new Set<string>()
/** 書いている途中の元の音 */
const writing = new Set<string>()

/** 元の音を小分けにして Worker に渡す。複製は 4 MB ずつで、そのたびに画面に順番を譲る */
async function writeSource(s: Source) {
  const key = sourceKey(s.id)
  const { channels } = s.clip
  send({ type: 'begin', key, channels: channels.length, length: channels[0].length })
  for (const [c, data] of channels.entries()) {
    for (let offset = 0; offset < data.length; offset += CHUNK) {
      await idle()
      const part = data.slice(offset, offset + CHUNK)
      send({ type: 'chunk', key, channel: c, offset, data: part }, [part.buffer])
    }
  }
  send({ type: 'end', key })
}

/** 今の作業（全タブ）を書く。元の音はまだ書いていないものだけ、どのタブでも使われなくなったものは消す */
/** `reference` なら、場所のわかる元の音は書かずに場所だけを書く */
export async function saveAutosave(list: SavedTab[], active: number, reference = false) {
  const isRef = (s: Source) => !!(reference && (s.path || s.missing))
  for (const s of list.flatMap((x) => x.project.sources).filter((s) => !isRef(s))) {
    if (written.has(s.id) || writing.has(s.id)) continue
    writing.add(s.id)
    await writeSource(s).finally(() => writing.delete(s.id))
    written.add(s.id)
  }
  markActivity('autosave')
  const tabs = list.map(({ project: p, fileName }): TabMeta => ({
    fileName,
    sources: p.sources.map((s) => ({ id: s.id, name: s.name, sampleRate: s.clip.sampleRate, ...(isRef(s) ? { path: s.path ?? s.missing, ...(s.handle ? { handle: s.handle } : {}), channels: s.clip.channels.length, frames: s.clip.channels[0].length } : {}) })),
    tempo: p.tempo,
    markers: p.markers,
    master: p.master,
    tracks: p.tracks,
    blocks: p.blocks,
    midi: p.midi,
    end: p.end,
  }))
  send({ type: 'put', key: metaKey(), value: { formatVersion: FORMAT, active, tabs } satisfies Meta })
  const used = new Set(list.flatMap((x) => x.project.sources.filter((s) => !isRef(s)).map((s) => s.id)))
  const unused = [...written].filter((id) => !used.has(id))
  if (unused.length) {
    send({ type: 'delete', keys: unused.map(sourceKey) })
    for (const id of unused) written.delete(id)
  }
}

/** 前回の作業（全タブと、表示していたタブの位置）。なければ null */
export async function loadAutosave(): Promise<{ tabs: SavedTab[]; active: number } | null> {
  const meta = await get<Meta>(metaKey())
  if (!meta) return null
  const all = tabsOf(meta)
  const kept = all.tabs.filter((m) => m.blocks?.length || m.midi?.length)
  if (!kept.length) return null
  const tabs: SavedTab[] = []
  for (const m of kept) tabs.push(await loadTab(m))
  return { tabs, active: Math.max(0, kept.indexOf(all.tabs[all.active])) }
}

async function loadTab(meta: TabMeta): Promise<SavedTab> {
  const sources: Source[] = []
  // IDB 接続と Worker 往復を音声ソースごとに繰り返さず、少数ずつ同じ読み取りトランザクションで取る
  for (let i = 0; i < meta.sources.length; i += 4) {
    const batch = meta.sources.slice(i, i + 4)
    const values = await getMany<Float32Array[]>(batch.map((s) => sourceKey(s.id)))
    batch.forEach((s, index) => {
      const channels = values[index]
      if (!channels?.length) return
      const clip: Clip = { sampleRate: s.sampleRate, channels }
      sources.push({ id: s.id, name: s.name, clip, duration: channels[0].length / s.sampleRate, ...(s.path ? { path: s.path } : {}), ...(s.handle ? { handle: s.handle } : {}) })
      written.add(s.id)
    })
  }
  // 場所だけを書いた元の音は、そのファイルから読み直す。読めなければ無音を置き、あとから割り当てる
  for (const s of meta.sources) {
    if (!s.path || !s.frames || sources.some((x) => x.id === s.id)) continue
    const clip = await readAudioAt(s.path, s.handle)
    if (clip) sources.push({ id: s.id, name: s.name, clip, duration: clip.channels[0].length / clip.sampleRate, path: s.path, ...(s.handle ? { handle: s.handle } : {}) })
    else sources.push({ id: s.id, name: s.name, clip: { sampleRate: s.sampleRate, channels: Array.from({ length: s.channels ?? 1 }, () => new Float32Array(s.frames!)) }, duration: s.frames / s.sampleRate, missing: s.path, ...(s.handle ? { handle: s.handle } : {}) })
  }
  // 元の音が読めなかった波形ブロックは除く
  const blocks = meta.blocks.filter((b) => sources.some((s) => s.id === b.source)).map(fillBlock)
  const base = newProject()
  const tempo = { ...DEFAULT_TEMPO, ...meta.tempo }
  const markers = meta.markers ?? []
  return {
    project: { sources, tempo, markers, master: { ...base.master, ...meta.master }, tracks: meta.tracks?.length ? meta.tracks.map(fillTrack) : base.tracks, blocks, ...(meta.midi?.length ? { midi: meta.midi.map((b: MidiBlock) => fillMidi(b, tempo, markers)) } : {}), ...(meta.end !== undefined ? { end: meta.end } : {}) },
    fileName: meta.fileName,
  }
}

/** このウィンドウの自動保存を消す（自動保存をやめたとき。ほかのウィンドウのものは残す） */
export async function clearAutosave() {
  const m = await get<Meta>(metaKey())
  const ids = m ? tabsOf(m).tabs.flatMap((x) => x.sources.map((s) => s.id)) : []
  send({ type: 'delete', keys: [metaKey(), ...ids.map(sourceKey)] })
  written.clear()
}
