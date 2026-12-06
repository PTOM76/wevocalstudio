// ほかの DAW のプロジェクト（.rpp、.dawproject、それらを入れた zip）を開く（memo/daw-exchange.md）。音声は zip の中か、一緒に選んだファイルから名前で探す
import { readZip } from 'pevenmui/web'
import { decodeFile, externalPackage, findPlugin, installedPlugins, installPackage, jsfxPackage, readReaperJsfx, vstParamsFromChunk, type Clip, type PluginManifest } from 'wevocal-lib'
import type { Project } from '../project'
import { refOfFile, type AudioRef } from '../storage/audioRef'
import { readDawproject } from './dawprojectRead'
import { baseName, fromExchange } from './fromExchange'
import { readRpp } from './rppRead'
import { jsToBuiltin } from './reaperBuiltin'
import { readFxp, readVstPreset } from './vstPreset'
import type { XProject } from './exchange'
import type { ReaperPitchMap } from './reaperPitch'

const ext = (name: string) => name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? ''
/** DAWproject の VST の状態（zip の中の .fxp、.vstpreset）を読み、つまみの値か状態の塊にする。読めないファイルは既定の値のまま */
async function readPresets(x: XProject, entries: Map<string, Blob>) {
  for (const t of x.tracks)
    for (const f of t.fx ?? []) {
      if (f.kind !== 'vst' || !f.statePath) continue
      const blob = entries.get(f.statePath.replace(/\\/g, '/'))
      if (!blob) continue
      const b = new Uint8Array(await blob.arrayBuffer())
      if (f.cid) {
        const p = readVstPreset(b)
        if (p) f.chunk = p.state
      } else {
        const p = readFxp(b)
        if (p?.chunk) f.chunk = p.chunk
        if (p?.params) f.params = p.params
        if (p && !f.uniqueId) f.uniqueId = p.uniqueId
      }
    }
}

/** ほかの DAW のプロジェクトとして開くファイルか（zip は中を見るまで分からないので、開いてみる） */
export const isDawFile = (f: File) => ['.rpp', '.dawproject', '.zip'].includes(ext(f.name))
export const DAW_ACCEPT = '.rpp,.dawproject,.zip'

export interface DawImport {
  project: Project
  name: string
  /** 見つからなかった音声の数 */
  missing: number
  /** 読めなかったクリップやアイテムの数 */
  skipped: number
}

/** files のうち、ほかの DAW のプロジェクトを 1 つ開く。残りのファイルは音声の候補にする。プロジェクトが無ければ null */
export async function importDaw(files: File[], pitchMap?: ReaperPitchMap): Promise<DawImport | null> {
  const main = files.find((f) => ext(f.name) === '.rpp') ?? files.find((f) => ['.dawproject', '.zip'].includes(ext(f.name)))
  if (!main) return null
  let x: XProject
  let skipped = 0
  let entries = new Map<string, Blob>()
  if (ext(main.name) === '.rpp') {
    const r = readRpp(await main.text())
    x = r.project
    skipped = r.notes.skippedItems + r.notes.skippedFx
  } else {
    entries = await readZip(main)
    const xml = entries.get('project.xml')
    const rpp = [...entries.keys()].find((k) => ext(k) === '.rpp')
    if (xml) {
      const r = readDawproject(await xml.text())
      x = r.project
      skipped = r.notes.skippedClips
      await readPresets(x, entries)
    } else if (rpp) {
      const r = readRpp(await entries.get(rpp)!.text())
      x = r.project
      skipped = r.notes.skippedItems + r.notes.skippedFx
      // .rpp の置き場所からの相対のパスにする
      const dir = rpp.includes('/') ? rpp.slice(0, rpp.lastIndexOf('/') + 1) : ''
      if (dir) entries = new Map([...entries].map(([k, v]) => [k.startsWith(dir) ? k.slice(dir.length) : k, v]))
    } else return null
  }

  // 音声を探す（パスがそのままあるもの、なければ同じ名前のもの）
  const byName = new Map<string, Blob>()
  for (const [k, v] of entries) byName.set(baseName(k).toLowerCase(), v)
  for (const f of files) if (f !== main) byName.set(f.name.toLowerCase(), f)
  const audio = new Map<string, Clip>()
  // 一緒に選んだファイルから読んだ音の場所（zip の中の音には無い）。参照で保存するときに使う
  const refs = new Map<Clip, AudioRef>()
  const paths = new Set(x.tracks.flatMap((t) => t.clips.map((c) => c.file)))
  for (const path of paths) {
    const blob = entries.get(path.replace(/\\/g, '/')) ?? byName.get(baseName(path).toLowerCase())
    if (!blob) continue
    try {
      const clip = await decodeFile(blob instanceof File ? blob : new File([blob], baseName(path)))
      audio.set(path, clip)
      const ref = blob instanceof File && files.includes(blob) ? await refOfFile(blob) : undefined
      if (ref) refs.set(clip, ref)
    } catch (e) {
      console.warn('Failed to decode audio for DAW import', { path, error: e })
    }
  }
  const jsfx = await installReaperJsfx(x)
  const { project, missing, skippedFx } = fromExchange(x, audio, installedPlugins(), pitchMap, jsfx)
  project.sources = project.sources.map((s) => (refs.has(s.clip) ? { ...s, ...refs.get(s.clip) } : s))
  // 塊でしか状態を持たない VST は、塊を戻したときのつまみの値を VST から読み、画面のつまみと音をそろえる
  for (const t of project.tracks)
    for (const s of t.fx ?? []) {
      const pkg = s.state ? externalPackage(findPlugin(s.plugin)) : null
      if (!pkg || pkg.manifest.format !== 'vst') continue
      const params = await vstParamsFromChunk(pkg, Uint8Array.from(atob(s.state!), (c) => c.charCodeAt(0)))
      if (params) pkg.manifest.params.forEach((d, i) => params[i] !== undefined && (s.values[d.id] = params[i]))
    }
  return { project, name: main.name.replace(/\.[^.]+$/, ''), missing, skipped: skipped + skippedFx }
}

/** ネイティブ版: 組み込みの FX にできない JSFX を、REAPER の Effects から読んで導入する（REAPER のパス → マニフェスト）。PWA 版や、見つからないものは入れない */
async function installReaperJsfx(x: XProject): Promise<Map<string, PluginManifest>> {
  const out = new Map<string, PluginManifest>()
  const paths = new Set(x.tracks.flatMap((t) => (t.fx ?? []).flatMap((fx) => (fx.kind === 'js' && !jsToBuiltin(fx) ? [fx.path] : []))))
  for (const path of paths) {
    const text = await readReaperJsfx(path)
    if (text === null) continue
    try {
      const pkg = await jsfxPackage(text, path)
      if (!findPlugin(pkg.manifest.id)) await installPackage(pkg)
      out.set(path, pkg.manifest)
    } catch (e) {
      console.warn('Failed to import JSFX from REAPER', { path, error: e })
    }
  }
  return out
}