// REAPER の JSFX を、導入した JSFX のプラグインの項目にするテスト（マニフェストとスライダーの値は架空のもの）
import { describe, expect, it } from 'vitest'
import type { PluginManifest } from 'wevocal-lib'
import { jsfxSlot } from './fromExchange'

const manifest = {
  id: 'jsfx.test-000000000000',
  api: 1,
  kind: 'fx',
  format: 'wevocal',
  version: '1.0.0',
  author: 'JSFX',
  name: 'name',
  params: [
    { id: 's1', name: 'param.s1', min: -24, max: 24, default: 0 },
    { id: 's3', name: 'param.s3', min: 0, max: 2, default: 0, choices: ['a', 'b', 'c'] },
  ],
} satisfies PluginManifest

describe('jsfxSlot', () => {
  it('スライダーの番号の値を、同じ番号のつまみに入れる（無い番号と、つまみの無いスライダーは入れない）', () => {
    const slot = jsfxSlot({ kind: 'js', on: false, path: 'mine/test', sliders: [-6, 0.5, undefined] }, new Map([['mine/test', manifest]]))
    expect(slot).toEqual({ plugin: manifest.id, version: '1.0.0', on: false, values: { s1: -6 } })
  })

  it('導入していない JSFX は null', () => {
    expect(jsfxSlot({ kind: 'js', on: true, path: 'other', sliders: [] }, new Map([['mine/test', manifest]]))).toBeNull()
  })
})
