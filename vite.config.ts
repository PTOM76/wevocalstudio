import { existsSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import pkg from './package.json' with { type: 'json' }
import { APP_INFO } from './src/appInfo.ts'

const root = dirname(fileURLToPath(import.meta.url))
/** ネイティブ版（Tauri）のビルドか */
const NATIVE = !!process.env.TAURI_ENV_PLATFORM

/** submodule（`name/`）の場所。`env` を指定するか、隣の WeVocalSynth の中にあればそちらを使い（両方を直しながら開発できるように）、なければ自分の submodule */
function submodule(name: string, entry: string, env: string | undefined) {
  const synth = resolve(root, '../wevocalsynth', name)
  return env ?? (existsSync(resolve(synth, entry)) ? synth : resolve(root, name))
}
// PevenMUI（画面の部品）と wevocal-lib（音声の読み込み、書き出し。TypeScript 側は web/）
const pevenmui = submodule('pevenmui', 'src/index.ts', process.env.PEVENMUI_PATH)
const wevocalLib = submodule('wevocal-lib', 'web/src/index.ts', process.env.WEVOCAL_LIB_PATH)
// WeVocalAnalyzer のライブラリ（スペクトログラム、F0。src/ は画面を持たない）。WeVocalSynth の中の analyzer/ を使う
const analyzer = submodule('analyzer', 'src/index.ts', process.env.ANALYZER_PATH)
// WeVocalExtractor（ボーカル抽出）。本体は追加機能として配り、アプリは手順（src/host.ts）だけを使う
const extractor = submodule('extractor', 'src/host.ts', process.env.EXTRACTOR_PATH)
// WeVocalConverter（動画の書き出し）。本体は追加機能として配り、アプリは手順（src/host.ts）とダイアログだけを使う
const converter = submodule('converter', 'src/host.ts', process.env.CONVERTER_PATH)
// 場所が決まるのは実行時なので、動的に読み込む（Node が .ts の型を取り除いて読む）
const { ISOLATION_SCRIPT, pevenAddonsRoute, pevenApp, pevenIsolation, pevenManifest }: typeof import('./pevenmui/src/vite.ts') = await import(pathToFileURL(resolve(pevenmui, 'src/vite.ts')).href)

export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  resolve: {
    alias: [
      { find: /^pevenmui$/, replacement: resolve(pevenmui, 'src/index.ts') },
      { find: /^pevenmui\/web$/, replacement: resolve(pevenmui, 'src/web/index.ts') },
      { find: /^pevenmui\/pwa$/, replacement: resolve(pevenmui, 'src/pwa/index.ts') },
      { find: /^pevenmui\/debug$/, replacement: resolve(pevenmui, 'src/debug/index.ts') },
      { find: /^wevocalextractor\/host$/, replacement: resolve(extractor, 'src/host.ts') },
      { find: /^wevocalextractor\/compat$/, replacement: resolve(extractor, 'src/compat.ts') },
      { find: /^wevocalextractor\/diagnose$/, replacement: resolve(extractor, 'src/hostDiagnose.ts') },
      { find: /^wevocalconverter\/host$/, replacement: resolve(converter, 'src/host.ts') },
      { find: /^wevocalanalyzer\/kanaCut$/, replacement: resolve(analyzer, 'src/kanaCut.ts') },
      { find: /^wevocalanalyzer\/KanaCutDialog$/, replacement: resolve(analyzer, 'src/KanaCutDialog.tsx') },
      { find: /^wevocalconverter\/VideoExportDialog$/, replacement: resolve(converter, 'src/VideoExportDialog.tsx') },
      { find: /^wevocalanalyzer$/, replacement: resolve(analyzer, 'src/index.ts') },
      { find: /^wevocal-lib\/react$/, replacement: resolve(wevocalLib, 'web/src/react/index.ts') },
      { find: /^wevocal-lib\/stream$/, replacement: resolve(wevocalLib, 'web/src/plugins/stream/index.ts') },
      { find: /^wevocal-lib$/, replacement: resolve(wevocalLib, 'web/src/index.ts') },
    ],
    // 外にある pevenmui から読み込む React、MUI も、このアプリと同じものにする（2 つになると動かない）
    dedupe: ['react', 'react-dom', '@mui/material', '@emotion/react', '@emotion/styled', '@fortawesome/react-fontawesome'],
  },
  build: {
    rolldownOptions: {
      output: {
        // 版ごとにほとんど変わらないライブラリを別のファイルにし、更新のときにアプリの部分だけ取り直せばよいようにする（WeVocalSynth と同じ）
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
            { name: 'mui', test: /node_modules[\\/](@mui|@emotion|@popperjs|stylis)/, priority: 1 },
          ],
        },
      },
    },
  },
  server: { fs: { allow: [root, pevenmui, wevocalLib, analyzer, extractor, converter, resolve(pevenmui, '..')] } },
  // 版（__APP_VERSION__、__APP_COMMIT__、version.json）と、index.html の名前、言語、配信先の URL
  plugins: [
    react(),
    pevenApp(APP_INFO, { version: pkg.version, root }),
    // 音のデータを再生のミキサー（AudioWorklet）と写さずに共有する（SharedArrayBuffer）ため、cross-origin isolation にする（WeVocalSynth と同じ）
    pevenIsolation(),
    // PWA（WeVocalAnalyzer と同じ）。新しい版は利用者が「更新」を押したときに切り替える。
    // ネイティブ版（Tauri）は、アプリ本体を事前に保存せず、追加機能を保存先から返すためだけに Service Worker を使う
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        ...pevenManifest(APP_INFO),
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
        // インストールした PWA を、プロジェクトファイル（.wvst。短くする前の .wvstudio も）を開くアプリとして OS に登録する（File Handling API。Chrome、Edge のデスクトップ版）。
        // 音声ファイル（.mp3 など）は登録しない。ブラウザの確認画面の「次のファイル形式の設定を保存」が登録した形式すべてに効き、
        // 普段の音声ファイルまでこのアプリで開くようになってしまうため（WeVocalSynth と同じ）。.wvsp は WeVocalSynth が登録するので、ここでは登録しない。
        // ダブルクリックで起動したファイルは launchQueue で受け取る（src/useProjectFile.ts）
        file_handlers: [
          {
            action: './',
            accept: { 'application/x-wevocalstudio-project': ['.wvst', '.wvstudio'] },
          },
        ],
        // 複数のファイルを開いたときも、窓は1つで受け取る
        launch_handler: { client_mode: 'focus-existing' },
      },
      workbox: {
        inlineWorkboxRuntime: true,
        // ページの応答に COOP/COEP を足す（pevenIsolation）
        importScripts: [ISOLATION_SCRIPT],
        // 更新で切り替わったときに、名前の違う古い版のキャッシュを消す
        cleanupOutdatedCaches: true,
        // wasm もオフラインで使えるようにキャッシュ対象に含める。フォントは woff2 だけ（woff は woff2 に対応しないブラウザ用で、読まれない）
        globPatterns: NATIVE ? [] : ['**/*.{js,css,html,svg,png,woff2,wasm}'],
        navigateFallback: NATIVE ? null : 'index.html',
        // ネイティブ版は、初めて起動したときから追加機能を返せるよう、すぐに有効にしてページを受け持つ（事前に保存するものが無いので、更新の確認も要らない）
        skipWaiting: NATIVE,
        clientsClaim: NATIVE,
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        // 追加機能はアプリ本体のプリキャッシュに入れず、導入した人だけ別のキャッシュに保存する（WeVocalSynth と同じ）
        globIgnores: ['addons/**'],
        // 追加機能のページ（addons/ 以下）を開いたときにアプリ本体の index.html を返さない
        navigateFallbackDenylist: [/\/addons\//],
        // 追加機能のファイルを保存先から返す（保存先の名前は app.id から決まる。pevenmui/src/addons/store.ts）
        runtimeCaching: [pevenAddonsRoute(APP_INFO.id, 'wevocal-addons')],
      },
    }),
    // ネイティブ版は、追加機能をアプリに入れない（使うときに公開しているサイトから取る。インストーラーが大きくなるため）
    {
      name: 'native-without-addons',
      apply: 'build',
      closeBundle() {
        if (NATIVE) rmSync(resolve(root, 'dist/addons'), { recursive: true, force: true })
      },
    },
  ],
})
