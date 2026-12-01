// 2 つのコミットの間の変更が、PWA 版とネイティブ版のどちらに関係するかを調べる（サブモジュールの中の変更も見る）。
// 使い方: node scripts/changes.mjs [base] [head]（base を省くと最新のタグ、head を省くと HEAD）。結果は pwa=true|false と native=true|false の 2 行。
// GITHUB_OUTPUT があれば、そこにも書く（GitHub Actions で、ほかの段から使う）
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim()

/** ネイティブ版だけに関係する場所 */
const NATIVE_ONLY = [/^src-tauri\//, /^wevocal-lib\/native\//, /^\.github\/workflows\/native\.yml$/, /^scripts\/release-native\.mjs$/]
/** PWA 版だけに関係する場所 */
const PWA_ONLY = [/^\.github\/workflows\/deploy\.yml$/]
/** どちらにも関係しない場所（文書、テスト） */
const NEITHER = [/^docs\//, /\.md$/, /\.test\.tsx?$/, /^memo\//, /^scripts\/screenshots\//, /^\.github\/(?!workflows\/(deploy|native)\.yml)/]

/** dir（リポジトリ）の a..b で変わったファイル（サブモジュールは中のファイルに展開し、prefix を付ける） */
function changed(dir, a, b, prefix = '') {
  const out = []
  const lines = git(dir, 'diff', '--raw', '--no-renames', a, b).split('\n').filter(Boolean)
  for (const line of lines) {
    const [meta, path] = line.split('\t')
    const [, modeA, modeB, shaA, shaB] = meta.split(' ')
    // サブモジュール（gitlink）は、中のコミットの間を比べる
    if (modeA === ':160000' || modeB === '160000') {
      const sub = resolve(dir, path)
      try {
        if (/^0+$/.test(shaA) || /^0+$/.test(shaB)) throw new Error('added or removed')
        try {
          git(sub, 'cat-file', '-e', `${shaA}^{commit}`)
        } catch {
          git(sub, 'fetch', '--quiet', 'origin', shaA)
        }
        out.push(...changed(sub, shaA, shaB, `${prefix}${path}/`))
      } catch {
        // 比べられないときは、両方に関係するとみなす
        out.push(`${prefix}${path}/?`)
      }
      continue
    }
    out.push(prefix + path)
  }
  return out
}

const base = process.argv[2] ?? git(root, 'describe', '--tags', '--abbrev=0')
const head = process.argv[3] ?? 'HEAD'
let pwa = false
let native = false
for (const f of changed(root, base, head)) {
  if (NEITHER.some((r) => r.test(f))) continue
  if (NATIVE_ONLY.some((r) => r.test(f))) native = true
  else if (PWA_ONLY.some((r) => r.test(f))) pwa = true
  else pwa = native = true
}
const result = `pwa=${pwa}\nnative=${native}\n`
process.stdout.write(result)
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, result)
