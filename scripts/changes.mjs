// 2 つのコミットの間の変更が、PWA 版とネイティブ版のどちらに関係するかを調べる（サブモジュールの中の変更も見る）。
// 使い方: node scripts/changes.mjs [base] [head]（base を省くと最新のタグ、head を省くと HEAD）。結果は pwa=true|false と native=true|false の 2 行。
// 迷うもの（どこにも当てはまらない場所、比べられなかったサブモジュール）は両方に関係するとみなす（公開が漏れるより、余分に公開する方を選ぶ）。
// 振り分けた理由はファイルごとに標準エラーへ出す。GITHUB_OUTPUT があれば結果を、GITHUB_STEP_SUMMARY があれば表を書く（GitHub Actions）
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** ネイティブ版だけに関係する場所 */
export const NATIVE_ONLY = [/^src-tauri\//, /^wevocal-lib\/native\//, /^\.github\/workflows\/native\.yml$/, /^scripts\/release-native\.mjs$/]
/** PWA 版だけに関係する場所 */
export const PWA_ONLY = [/^\.github\/workflows\/deploy\.yml$/]
/** どちらにも関係しない場所（文書、テスト、手元の道具） */
export const NEITHER = [
  /^(docs|memo)\//,
  /(^|\/)(README|AGENTS|CLAUDE|CHANGELOG|TASK|HANDOFF)\.md$/,
  /\.test\.tsx?$/,
  /^scripts\/screenshots\//,
  /^scripts\/(test-)?changes\.mjs$/,
  /^\.github\/(?!workflows\/(deploy|native)\.yml$)/,
]

/** 1 つのファイルの振り分け（'native' | 'pwa' | 'neither' | 'both'）。名前に ? が付いたもの（比べられなかったサブモジュール）は both */
export function classify(file) {
  if (file.endsWith('?')) return 'both'
  if (NEITHER.some((r) => r.test(file))) return 'neither'
  if (NATIVE_ONLY.some((r) => r.test(file))) return 'native'
  if (PWA_ONLY.some((r) => r.test(file))) return 'pwa'
  return 'both'
}

/** ファイルの一覧から、PWA 版とネイティブ版を作り直す必要があるか */
export function decide(files) {
  const kinds = files.map(classify)
  return {
    pwa: kinds.some((k) => k === 'pwa' || k === 'both'),
    native: kinds.some((k) => k === 'native' || k === 'both'),
  }
}

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim()

/** dir（リポジトリ）の a..b で変わったファイル（サブモジュールは中のファイルに展開し、prefix を付ける。比べられなければ「名前/?」） */
function changed(dir, a, b, prefix = '') {
  const out = []
  const lines = git(dir, 'diff', '--raw', '--no-renames', a, b).split('\n').filter(Boolean)
  for (const line of lines) {
    const [meta, path] = line.split('\t')
    const [modeA, modeB, shaA, shaB] = meta.replace(/^:/, '').split(' ')
    if (modeA === '160000' || modeB === '160000') {
      const sub = resolve(dir, path)
      try {
        if (/^0+$/.test(shaA) || /^0+$/.test(shaB)) throw new Error('added or removed')
        try {
          git(sub, 'cat-file', '-e', `${shaA}^{commit}`)
        } catch {
          git(sub, 'fetch', '--quiet', 'origin', shaA)
        }
        out.push(...changed(sub, shaA, shaB, `${prefix}${path}/`))
      } catch (e) {
        console.error(`${prefix}${path}: サブモジュールを比べられない（${String(e).split('\n')[0]}）。両方に関係するとみなす`)
        out.push(`${prefix}${path}/?`)
      }
      continue
    }
    out.push(prefix + path)
  }
  return out
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, '..')
  const base = process.argv[2] ?? git(root, 'describe', '--tags', '--abbrev=0')
  const head = process.argv[3] ?? 'HEAD'
  const files = changed(root, base, head)
  for (const f of files) console.error(`${classify(f).padEnd(7)} ${f}`)
  const { pwa, native } = decide(files)
  const result = `pwa=${pwa}\nnative=${native}\n`
  process.stdout.write(result)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, result)
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = files.map((f) => `| ${classify(f)} | \`${f}\` |`).join('\n')
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 変更の振り分け（${base.slice(0, 12)}..${head.slice(0, 12)}）\n\nPWA 版: **${pwa}**、ネイティブ版: **${native}**\n\n| 振り分け | ファイル |\n| --- | --- |\n${rows}\n`)
  }
}
