// プロジェクトファイル（.wvst）の読み書き。先頭に JSON（トラック、波形ブロック、元の音の形）、そのあとに元の音の PCM を並べる
import type { Clip } from 'wevocal-lib'
import { readAudioAt } from './storage/audioRef'
import { relativePath, resolvePath } from './storage/audioPath'
import { DEFAULT_TEMPO, fillBlock, fillMidi, fillTrack, newProject, type MidiBlock, type Project, type Source } from './project'

export const PROJECT_EXT = '.wvst'
/** 拡張子を短くする前の名前（中身は同じなので、そのまま開く） */
export const LEGACY_PROJECT_EXT = '.wvstudio'
const MAGIC = 'WVST'
/** 形を変えたら上げる。古い版は読み替える（docs/ARCHITECTURE.md の「保存したデータは壊さない」）。3 は音声をパスで参照するもの（参照が無ければ 2 で書く） */
const VERSION = 3

interface StoredSource {
  id: string
  name: string
  /** 見つからなかった音声のパス（Source の missing） */
  missing?: string
  /** 参照する音声ファイルの場所と、プロジェクトファイルからの相対パス。あるものは PCM を並べない */
  path?: string
  rel?: string
  /** PWA 版で、音声ファイルのハンドルを置いた IndexedDB のキー（同じブラウザーで開いたときだけ使える） */
  handle?: string
  sampleRate: number
  channels: number
  frames: number
}

interface Header {
  version: number
  sources: StoredSource[]
  tempo?: Project['tempo']
  markers?: Project['markers']
  master: Project['master']
  tracks: Project['tracks']
  blocks: Project['blocks']
  midi?: Project['midi']
  end?: number
}

/** 書き方。`reference` なら、場所のわかる音声（Source の path）は PCM の代わりにパスを書く。`projectPath` は保存先（相対パスを作る） */
export interface WriteOptions {
  reference?: boolean
  projectPath?: string | null
}

/** 参照で書く音声か */
/** 参照で書く音声か。見つからない音声も、無音を入れずに探す場所を書く */
const referenced = (s: Source, o: WriteOptions) => !!(o.reference && (s.path || s.missing))
/** 参照で書く場所（見つからない音声は、探していた場所） */
const refPath = (s: Source) => s.path ?? s.missing!

/** プロジェクトを 1 つのファイルにする。PCM は 32bit float のまま（元の音を劣化させない） */
export function writeProject(p: Project, o: WriteOptions = {}): Blob {
  const refs = p.sources.some((s) => referenced(s, o))
  const header: Header = {
    version: refs ? VERSION : 2,
    sources: p.sources.map((s) => {
      const rel = referenced(s, o) && o.projectPath ? relativePath(o.projectPath, refPath(s)) : undefined
      return { id: s.id, name: s.name, ...(s.missing ? { missing: s.missing } : {}), ...(referenced(s, o) ? { path: refPath(s), ...(rel ? { rel } : {}), ...(s.handle ? { handle: s.handle } : {}) } : {}), sampleRate: s.clip.sampleRate, channels: s.clip.channels.length, frames: s.clip.channels[0].length }
    }),
    tempo: p.tempo,
    markers: p.markers,
    master: p.master,
    tracks: p.tracks,
    blocks: p.blocks,
    ...(p.midi?.length ? { midi: p.midi } : {}),
    end: p.end,
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  // PCM を 4 バイト境界から始める（Float32Array で直接読めるように）
  const pad = (4 - ((8 + json.length) % 4)) % 4
  const head = new Uint8Array(8 + json.length + pad)
  head.set(new TextEncoder().encode(MAGIC), 0)
  new DataView(head.buffer).setUint32(4, json.length, true)
  head.set(json, 8)
  const pcm = p.sources.filter((s) => !referenced(s, o)).flatMap((s) => s.clip.channels.map((c) => c as Float32Array<ArrayBuffer>))
  return new Blob([head, ...pcm], { type: 'application/octet-stream' })
}

/** 読んだプロジェクトと、参照の音声のうち見つからなかったものの数 */
export interface ReadResult {
  project: Project
  missing: number
}

/** 参照の音声を、相対パス、保存したときの場所の順に探して読む。長さが違えば別のファイルとして扱う（保存したときに見つからなかったものは、長さがわからないので見ない） */
async function readReferenced(s: StoredSource, projectPath: string | null | undefined): Promise<Clip | null> {
  const paths = [...(s.rel && projectPath ? [resolvePath(projectPath, s.rel)] : []), s.path!]
  for (const path of paths) {
    const clip = await readAudioAt(path, s.handle)
    if (clip && (s.missing || (clip.channels[0]?.length === s.frames && clip.sampleRate === s.sampleRate))) return clip
  }
  return null
}

/** `projectPath` は開いたファイルの場所（ネイティブ版。参照の音声を相対パスで探す） */
export async function readProject(file: Blob, projectPath?: string | null): Promise<ReadResult> {
  const buf = await file.arrayBuffer()
  const view = new DataView(buf)
  if (buf.byteLength < 8 || new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== MAGIC) throw new Error('not a WeVocal Studio project')
  const length = view.getUint32(4, true)
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, length))) as Header
  if (header.version > VERSION) throw new Error('This project was saved by a newer version of WeVocal Studio')
  let at = 8 + length + ((4 - ((8 + length) % 4)) % 4)
  let missing = 0
  const sources: Source[] = []
  for (const s of header.sources) {
    if (s.path) {
      const clip = await readReferenced(s, projectPath)
      if (clip) sources.push({ id: s.id, name: s.name, clip, duration: clip.channels[0].length / clip.sampleRate, path: s.path, ...(s.handle ? { handle: s.handle } : {}) })
      else {
        // 見つからない音声は、長さだけ合わせた無音にして、あとから割り当てる（ほかの DAW から読み込んだときと同じ）
        missing++
        const clip: Clip = { sampleRate: s.sampleRate, channels: Array.from({ length: s.channels }, () => new Float32Array(s.frames)) }
        sources.push({ id: s.id, name: s.name, clip, duration: s.frames / s.sampleRate, missing: s.path, ...(s.handle ? { handle: s.handle } : {}) })
      }
      continue
    }
    const channels: Float32Array[] = []
    for (let c = 0; c < s.channels; c++) {
      channels.push(new Float32Array(buf, at, s.frames).slice())
      at += s.frames * 4
    }
    const clip: Clip = { sampleRate: s.sampleRate, channels }
    sources.push({ id: s.id, name: s.name, clip, duration: s.frames / s.sampleRate, ...(s.missing ? { missing: s.missing } : {}) })
  }
  // 足した項目が古いファイルに無くても動くよう、既定値で埋める
  const tempo = { ...DEFAULT_TEMPO, ...header.tempo }
  const markers = header.markers ?? []
  const project: Project = { ...newProject(), sources, tempo, markers, master: { ...newProject().master, ...header.master }, tracks: header.tracks.map(fillTrack), blocks: header.blocks.map(fillBlock), ...(header.midi?.length ? { midi: header.midi.map((b: MidiBlock) => fillMidi(b, tempo, markers)) } : {}), ...(header.end !== undefined ? { end: header.end } : {}) }
  return { project, missing }
}
