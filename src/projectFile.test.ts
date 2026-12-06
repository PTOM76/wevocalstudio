// projectFile.ts と storage/audioPath.ts のテスト（音声をパスで参照する保存と読み込み、相対パス）
import { describe, expect, it, vi } from 'vitest'
import type { Clip } from 'wevocal-lib'
import { newProject, type Project, type Source } from './project'
import { readProject, writeProject } from './projectFile'
import { relativePath, resolvePath } from './storage/audioPath'

// パスの音声の読み込みは、テストではこの表から返す
const { disk } = vi.hoisted(() => ({ disk: new Map<string, Clip>() }))
vi.mock('./storage/audioRef', () => ({ readAudioAt: async (path: string) => disk.get(path) ?? null }))

const clip = (n: number, v = 0.5): Clip => ({ sampleRate: 48000, channels: [new Float32Array(n).fill(v), new Float32Array(n).fill(-v)] })
const source = (id: string, c: Clip, path?: string): Source => ({ id, name: `${id}.wav`, clip: c, duration: c.channels[0].length / c.sampleRate, ...(path ? { path } : {}) })
const project = (sources: Source[]): Project => ({ ...newProject(), sources })

describe('relativePath と resolvePath', () => {
  it('同じフォルダー、下のフォルダー、上のフォルダー', () => {
    expect(relativePath('C:\\work\\song.wvst', 'C:\\work\\a.wav')).toBe('a.wav')
    expect(relativePath('C:\\work\\song.wvst', 'C:\\work\\Audio\\a.wav')).toBe('Audio/a.wav')
    expect(relativePath('C:\\work\\p\\song.wvst', 'c:\\work\\a.wav')).toBe('../a.wav')
    expect(relativePath('/home/u/song.wvst', '/home/u/a.wav')).toBe('a.wav')
  })
  it('ドライブが違えば相対にしない', () => {
    expect(relativePath('C:\\work\\song.wvst', 'D:\\a.wav')).toBeUndefined()
  })
  it('相対パスを戻す', () => {
    expect(resolvePath('D:\\moved\\song.wvst', 'Audio/a.wav')).toBe('D:\\moved\\Audio\\a.wav')
    expect(resolvePath('D:\\moved\\p\\song.wvst', '../a.wav')).toBe('D:\\moved\\a.wav')
    expect(resolvePath('/home/v/song.wvst', 'a.wav')).toBe('/home/v/a.wav')
  })
})

describe('writeProject と readProject', () => {
  it('参照しない設定では、場所があっても音声を入れる（版 2）', async () => {
    const blob = writeProject(project([source('a', clip(100), 'C:\\w\\a.wav')]))
    const { project: p, missing } = await readProject(blob)
    expect(missing).toBe(0)
    expect(p.sources[0].clip.channels[1][0]).toBe(-0.5)
  })

  it('参照する設定では、場所のある音声だけを入れず、ファイルから読む', async () => {
    disk.clear()
    disk.set('C:\\w\\a.wav', clip(100, 0.25))
    const p0 = project([source('a', clip(100, 0.25), 'C:\\w\\a.wav'), source('rec', clip(50))])
    const blob = writeProject(p0, { reference: true, projectPath: 'C:\\w\\song.wvst' })
    const embedded = writeProject(p0)
    expect(blob.size).toBeLessThan(embedded.size - 100 * 2 * 4 + 64)
    const { project: p, missing } = await readProject(blob, 'C:\\w\\song.wvst')
    expect(missing).toBe(0)
    expect(p.sources.map((s) => s.clip.channels[0][0])).toEqual([0.25, 0.5])
    expect(p.sources[0].path).toBe('C:\\w\\a.wav')
  })

  it('フォルダーごと移したときは相対パスで見つける', async () => {
    disk.clear()
    disk.set('D:\\moved\\a.wav', clip(100, 0.25))
    const blob = writeProject(project([source('a', clip(100, 0.25), 'C:\\w\\a.wav')]), { reference: true, projectPath: 'C:\\w\\song.wvst' })
    const { project: p, missing } = await readProject(blob, 'D:\\moved\\song.wvst')
    expect(missing).toBe(0)
    expect(p.sources[0].missing).toBeUndefined()
  })

  it('見つからないか長さが違えば、無音を置いて missing にする', async () => {
    disk.clear()
    disk.set('C:\\w\\a.wav', clip(99))
    const blob = writeProject(project([source('a', clip(100), 'C:\\w\\a.wav')]), { reference: true, projectPath: 'C:\\w\\song.wvst' })
    const { project: p, missing } = await readProject(blob, 'C:\\w\\song.wvst')
    expect(missing).toBe(1)
    expect(p.sources[0].missing).toBe('C:\\w\\a.wav')
    expect(p.sources[0].clip.channels.length).toBe(2)
    expect(p.sources[0].clip.channels[0].length).toBe(100)
  })
})

describe('見つからない音声の保存', () => {
  it('参照する設定では、無音を入れずに探す場所を書き、見つかれば長さが違っても読む', async () => {
    disk.clear()
    const silent: Source = { ...source('a', clip(100, 0)), missing: 'C:\w\a.wav' }
    const blob = writeProject(project([silent]), { reference: true, projectPath: 'C:\w\song.wvst' })
    expect(blob.size).toBeLessThan(writeProject(project([silent])).size - 100 * 2 * 4 + 64)
    expect((await readProject(blob, 'C:\w\song.wvst')).missing).toBe(1)
    disk.set('C:\w\a.wav', clip(80, 0.25))
    const { project: p, missing } = await readProject(blob, 'C:\w\song.wvst')
    expect(missing).toBe(0)
    expect(p.sources[0].missing).toBeUndefined()
    expect(p.sources[0].duration).toBeCloseTo(80 / 48000)
  })
})
