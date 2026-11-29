// pitchFx.ts のテスト（高品質の WevPitch を波形ブロックに合成する）
import { describe, expect, it } from 'vitest'
import type { Block, Project, Track } from '../project'
import { audioProject, PITCH_HQ, shiftBlock } from './pitchFx'

const block = (o: Partial<Block> = {}): Block => ({ id: 'b', track: 't', source: 's', start: 0, offset: 0, length: 1, rate: 1, gain: 0, pitch: 0, algorithm: 'wsola', preserveFormant: false, formant: 0, ...o }) as Block
const pitchSlot = (values: Record<string, number>) => ({ plugin: 'wevocal.pitch', on: true, values: { pitch: 3, formant: 0, keep: 1, algorithm: PITCH_HQ, ...values } })
const track = (o: Partial<Track> = {}): Track => ({ id: 't', name: 'T', volume: 0, pan: 0, ...o }) as Track
const project = (tracks: Track[], blocks: Block[]): Project => ({ tracks, blocks, sources: [] }) as unknown as Project

describe('shiftBlock', () => {
  it('変えていないブロックに、保持ありで足す', () => {
    expect(shiftBlock(block(), 3, 1, true)).toMatchObject({ pitch: 3, preserveFormant: true, formant: 1 })
  })
  it('保持なしで、フォルマントも動かさないときは、ピッチだけ', () => {
    expect(shiftBlock(block({ pitch: 2 }), 3, 0, false)).toMatchObject({ pitch: 5, preserveFormant: false, formant: 0 })
  })
  it('包絡を保つブロックは、フォルマントに分を足す', () => {
    expect(shiftBlock(block({ pitch: 2, preserveFormant: true, formant: 1 }), 3, 0, false)).toMatchObject({ pitch: 5, preserveFormant: true, formant: 4 })
  })
  it('保たないブロックを保持ありにすると、ブロックのピッチの分だけ包絡を動かす', () => {
    expect(shiftBlock(block({ pitch: 2 }), 3, 0, true)).toMatchObject({ pitch: 5, preserveFormant: true, formant: 2 })
  })
  it('ピッチカーブがあり合成できないときは null', () => {
    expect(shiftBlock(block({ curve: { from: 0, st: [0, 1] } } as Partial<Block>), 3, 0, true)).toBeNull()
  })
})

describe('audioProject', () => {
  it('先頭の高品質の WevPitch を外し、ブロックに足す', () => {
    const p = project([track({ fx: [pitchSlot({})] as never })], [block()])
    const q = audioProject(p)
    expect(q.tracks[0].fx).toEqual([])
    expect(q.blocks[0]).toMatchObject({ pitch: 3, preserveFormant: true })
    // 同じプロジェクトには同じものを返し、もう一度通しても変わらない
    expect(audioProject(p)).toBe(q)
    expect(audioProject(q)).toBe(q)
  })
  it('高品質でなければそのまま', () => {
    const p = project([track({ fx: [pitchSlot({ algorithm: 0 })] as never })], [block()])
    expect(audioProject(p)).toBe(p)
  })
  it('音源のあるトラックは合成しない', () => {
    const p = project([track({ fx: [pitchSlot({})] as never, instrument: { plugin: 'x', values: {} } as never })], [block()])
    expect(audioProject(p)).toBe(p)
  })
})
