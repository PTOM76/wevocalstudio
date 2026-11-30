// ネイティブ版（Tauri）を配布用にビルドし、GitHub Releases に下書きのリリースを作る（インストーラー、署名、ポータブル版の zip、自動更新の latest.json）。
// 使い方: npm run release:native [-- --no-build] [-- --publish] [-- --notes "…"]
//   署名の鍵は TAURI_SIGNING_PRIVATE_KEY（無ければ %USERPROFILE%\.tauri\wevocal-updater.key）。パスワードは TAURI_SIGNING_PRIVATE_KEY_PASSWORD（無ければ空）
//   --no-build はビルドを省き、できているものを上げる。--publish は下書きにせず公開する
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const has = (name) => args.includes(name)
const valueOf = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const run = (cmd, a, opts = {}) => {
  // シェルを通すのは npx だけ（Windows では npx.cmd のため）。ほかは引数をそのまま渡す（空白を含む場所のため）
  const r = spawnSync(cmd, a, { cwd: root, stdio: 'inherit', shell: cmd === 'npx' && process.platform === 'win32', ...opts })
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} が失敗した（${r.status}）`)
}
const out = (cmd, a) => execFileSync(cmd, a, { cwd: root, encoding: 'utf8' }).trim()

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const conf = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'))
const version = pkg.version
const tag = `v${version}`
const product = conf.productName
// git の origin から GitHub のリポジトリ（owner/name）
const remote = out('git', ['remote', 'get-url', 'origin'])
const repo = remote.replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '')
console.log(`${product} ${version} → ${repo} ${tag}`)

// リリースのタグは origin の HEAD に付ける。push していなければ止める
out('git', ['fetch', 'origin', '--quiet'])
const head = out('git', ['rev-parse', 'HEAD'])
const pushed = out('git', ['branch', '-r', '--contains', head])
if (!pushed) throw new Error('HEAD がまだ push されていない。push してからやり直す')

const bundle = join(root, 'src-tauri/target/release/bundle/nsis')
if (!has('--no-build')) {
  const key = process.env.TAURI_SIGNING_PRIVATE_KEY ?? join(homedir(), '.tauri/wevocal-updater.key')
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !existsSync(key)) throw new Error(`署名の鍵が無い: ${key}`)
  run('npx', ['tauri', 'build'], { env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' } })
}

// インストーラーと署名
const setup = readdirSync(bundle).find((f) => f.endsWith(`_${version}_x64-setup.exe`))
if (!setup) throw new Error(`インストーラーが無い（${bundle}）`)
const sig = readFileSync(join(bundle, `${setup}.sig`), 'utf8').trim()

// ポータブル版: アプリの実行ファイルと、32 ビットの VST を動かす子のプロセスを zip にする
const work = join(root, 'src-tauri/target/release/portable')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
const exe = readdirSync(join(root, 'src-tauri/target/release')).find((f) => f.endsWith('.exe') && !f.startsWith('wevocal-vst32'))
copyFileSync(join(root, 'src-tauri/target/release', exe), join(work, `${product}.exe`))
const vst32 = join(root, 'wevocal-lib/native/target/i686-pc-windows-msvc/release/wevocal-vst32.exe')
if (existsSync(vst32)) copyFileSync(vst32, join(work, 'wevocal-vst32.exe'))
const portable = join(root, 'src-tauri/target/release', `${product.replace(/ /g, '_')}_${version}_x64-portable.zip`)
rmSync(portable, { force: true })
run('tar', ['-a', '-c', '-f', portable, '-C', work, '.'])

// 自動更新の情報（アプリは releases/latest/download/latest.json を見る）
const url = `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(setup.replace(/ /g, '.'))}`
const notes = valueOf('--notes') ?? `${product} ${version}`
const latest = { version, notes, pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': { signature: sig, url } } }
const latestPath = join(root, 'src-tauri/target/release/latest.json')
writeFileSync(latestPath, JSON.stringify(latest, null, 2))

// GitHub はファイル名の空白を「.」に置き換えるので、URL もそれに合わせた（上の url）
const assets = [join(bundle, setup), join(bundle, `${setup}.sig`), portable, latestPath]
const draft = has('--publish') ? [] : ['--draft']
run('gh', ['release', 'create', tag, '--repo', repo, '--target', head, '--title', `${product} ${version}`, '--notes', notes, ...draft, ...assets])
console.log(has('--publish') ? '公開した' : '下書きを作った。GitHub で中身を確かめてから公開する')
