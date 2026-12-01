// scripts/changes.mjs の振り分けのテスト（node --test scripts/test-changes.mjs）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify, decide } from './changes.mjs'

test('ネイティブ版だけの場所', () => {
  for (const f of ['src-tauri/src/lib.rs', 'src-tauri/tauri.conf.json', 'wevocal-lib/native/src/scan.rs', '.github/workflows/native.yml', 'scripts/release-native.mjs']) assert.equal(classify(f), 'native', f)
})

test('PWA 版だけの場所', () => {
  assert.equal(classify('.github/workflows/deploy.yml'), 'pwa')
})

test('どちらにも関係しない場所', () => {
  for (const f of ['docs/MANUAL.md', 'README.md', 'AGENTS.md', 'wevocal-lib/README.md', 'src/engine/graph.test.ts', 'scripts/screenshots/dialogs.mjs', '.github/ISSUE_TEMPLATE/bug.md']) assert.equal(classify(f), 'neither', f)
})

test('画面と共通の部分は両方', () => {
  for (const f of ['src/App.tsx', 'src/i18n/ja_jp.json', 'wevocal-lib/web/src/plugins/host.ts', 'pevenmui/src/i18n.ts', 'package.json', 'package-lock.json', 'vite.config.ts', 'public/manifest.webmanifest', 'LICENSE-THIRD-PARTY.md', 'index.html']) assert.equal(classify(f), 'both', f)
})

test('比べられなかったサブモジュールは両方', () => {
  assert.equal(classify('wevocal-lib/?'), 'both')
})

test('まとめた判定', () => {
  assert.deepEqual(decide([]), { pwa: false, native: false })
  assert.deepEqual(decide(['docs/a.md']), { pwa: false, native: false })
  assert.deepEqual(decide(['src-tauri/src/lib.rs', 'docs/a.md']), { pwa: false, native: true })
  assert.deepEqual(decide(['.github/workflows/deploy.yml']), { pwa: true, native: false })
  assert.deepEqual(decide(['src-tauri/src/lib.rs', 'src/App.tsx']), { pwa: true, native: true })
})
