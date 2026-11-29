// WevPitch の高品質版。FX の列の先頭の WevPitch（処理方式「高品質」）を外し、その値を波形ブロックのピッチとフォルマントに足した、音のためのプロジェクトを作る（波形ブロックと同じ処理で鳴る）
import type { FxSlot } from 'wevocal-lib'
import { bakedTracks, descendants, frozenFxCount, midiBlocks, type Block, type Project, type Track } from '../project'

/** WevPitch のプラグインの id と、処理方式「高品質」の値 */
export const PITCH_ID = 'wevocal.pitch'
export const PITCH_HQ = 2

/** ブロックのピッチが時間で変わるか（ピッチカーブ、ピッチのエンベロープ） */
const varies = (b: Block) => !!b.curve?.st.some((v) => v !== 0) || !!b.pitchEnvelope?.some((p) => p.st !== 0)

/** WevPitch の値（半音のピッチ P、フォルマント F、保持するか）をブロックに足す。合成できなければ null */
export function shiftBlock(b: Block, P: number, F: number, keep: boolean): Block | null {
  // WevPitch の分の、包絡のずれ
  const add = keep ? F : P + F
  const pitch = b.pitch + P
  // ブロックが包絡を保っている（包絡のずれは b.formant で一定）
  if (b.preserveFormant || b.formant !== 0) return { ...b, pitch, preserveFormant: true, formant: b.formant + add }
  // 包絡はブロックのピッチに付いて動く。WevPitch も付いて動くなら、そのまま
  if (!keep && F === 0) return { ...b, pitch }
  if (varies(b)) return null
  return { ...b, pitch, preserveFormant: true, formant: b.pitch + add }
}

/** 先頭の FX が高品質の WevPitch で、オンで、オートメーションが無ければ、その項目 */
function hqSlot(t: Track): FxSlot | null {
  const s = (t.fx ?? [])[frozenFxCount(t)]
  if (!s || s.plugin !== PITCH_ID || !s.on || s.sidechain) return null
  if (Math.round(s.values.algorithm ?? 0) !== PITCH_HQ) return null
  if (s.auto && Object.values(s.auto).some((pts) => pts?.length)) return null
  return s
}

/** トラックに高品質の WevPitch を合成できるか（音源、MIDI ブロック、センドが無く、子は FX も音源も無い） */
function canFold(p: Project, t: Track): boolean {
  if (bakedTracks(p).has(t.id)) return false
  const tree = [t, ...descendants(p, t)]
  const ids = new Set(tree.map((x) => x.id))
  if (midiBlocks(p).some((b) => ids.has(b.track))) return false
  return tree.every((x) => !x.instrument && !x.sends?.length && (x === t || !(x.fx ?? []).length))
}

const cache = new WeakMap<Project, Project>()
const folded = new WeakSet<Project>()

/** 音のためのプロジェクト（高品質の WevPitch を波形ブロックに合成したもの）。合成するものが無ければ p のまま。同じ p には同じものを返す */
export function audioProject(p: Project): Project {
  if (folded.has(p)) return p
  const hit = cache.get(p)
  if (hit) return hit
  let tracks = p.tracks
  let blocks = p.blocks
  for (const t of p.tracks) {
    const s = hqSlot(t)
    if (!s || !canFold(p, t)) continue
    const ids = new Set([t.id, ...descendants(p, t).map((x) => x.id)])
    const P = s.values.pitch ?? 0
    const F = s.values.formant ?? 0
    const keep = (s.values.keep ?? 1) >= 0.5
    const next = blocks.map((b) => (ids.has(b.track) ? shiftBlock(b, P, F, keep) : b))
    if (next.some((b) => !b)) continue
    blocks = next as Block[]
    const at = frozenFxCount(t)
    tracks = tracks.map((x) => (x.id === t.id ? { ...x, fx: (x.fx ?? []).filter((_, i) => i !== at) } : x))
  }
  const out = tracks === p.tracks ? p : { ...p, tracks, blocks }
  cache.set(p, out)
  folded.add(out)
  return out
}
