// サンプラーのフォルマント保持で、音符の高さに合わせて作り終えた音（高さごとの Clip）。再生のノード（graph.ts）と先を走る方式（streamHost.ts）で使う
import type { Clip } from 'wevocal-lib'
import { clipFor } from '../dsp/pitch'
import { samplerShifts } from '../dsp/samplerPitch'
import type { Project, Track } from '../project'

/** 作り終えた高さだけを返す（作っている途中の高さは含めない。速度を変えて鳴らす） */
export function pitchedClips(p: Project, t: Track): Record<number, Clip> {
  const out: Record<number, Clip> = {}
  for (const s of samplerShifts(p)) {
    const source = s.track === t.id ? p.sources.find((x) => x.id === s.block.source) : undefined
    const made = source && clipFor(s.block, source)
    if (made) out[s.pitch] = made.clip
  }
  return out
}
