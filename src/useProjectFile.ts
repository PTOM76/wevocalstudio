// プロジェクトの開く、保存（上書きと名前を付けて）、書き出し、最近使用したファイル、OS から開く、閉じる前の確認（WeVocalSynth と同じ PevenMUI の fileAccess）
import { nativeLaunchFiles, nativePaths } from 'wevocal-lib'
import { useEffect, useRef, useState } from 'react'
import { startJob, useFilesPicker, useLeaveGuard, useRecentFiles } from 'pevenmui'
import { canSaveToFolder, configureFileAccess, fileRefOf, saveToFolder, initFileAccess, overwriteTarget, pickSaveTarget, rememberLaunched, rememberNativeFile, type SavedFile } from 'pevenmui/web'
import { nativePathOf } from 'pevenmui'
import { AUDIO_ACCEPT, WVSP_EXT, isWvspFile, EXPORT_EXT, EXPORT_MIME, encodeWav, exportAudio, finishClip, toFrames, type Range } from 'wevocal-lib'
import { renderMix, renderMixChunk } from './engine'
import type { ExportSettings } from 'wevocal-lib/react'
import { VIDEO_EXT, VIDEO_MIME, type VideoLook } from 'wevocalconverter/host'
import type { VideoExportSettings } from 'wevocalconverter/VideoExportDialog'
import { videoHost } from './addons'
import type { useT } from './i18n'
import { missingFx, songEnd, type Project } from './project'
import { isDirty } from './projectTabs'
import { exportWvsp } from './wvspExport'
import { exportRpp } from './exchange/exportRpp'
import { exportDawproject } from './exchange/exportDawproject'
import type { ExchangeBlocks } from './exchange/exchange'
import type { DawFormat } from './DawExportDialog'
import { DAW_ACCEPT, importDaw, isDawFile } from './exchange/importDaw'
import { optimizeProject, sourcesBytes, type OptimizeOptions } from './optimize'
import { LEGACY_PROJECT_EXT, PROJECT_EXT, readProject, writeProject } from './projectFile'
import type { Settings } from './settings/settings'
import { idbGet, idbPut } from './storage/idb'

// 最近使用したファイルの記録先と、フォルダーを覚える用途の名前の頭
initFileAccess({ store: { get: idbGet, put: async (k, v) => void (await idbPut(k, v)) }, idPrefix: 'wevocalstudio' })

const isProjectFile = (f: File) => [PROJECT_EXT, LEGACY_PROJECT_EXT].some((e) => f.name.toLowerCase().endsWith(e))
/** 音声ではなく、プロジェクトとして開くファイル（.wvst、.wvsp）。音声として読み込むと失敗する */
export const isProjectLike = (f: File) => isProjectFile(f) || isWvspFile(f) || isDawFile(f)

/** 動画のプレビューに描く長さ（秒） */
const PREVIEW_SECONDS = 10

export function useProjectFile(o: {
  t: ReturnType<typeof useT>
  settings: Settings
  project: Project
  fileName: string
  range: Range | null
  /** 開いたプロジェクトに切り替える（再生を止め、選択を消す。保存の印と上書き先は、呼び出し側が restore で入れる） */
  onOpened: (p: Project, name: string, file: SavedFile | null) => void
  /** 音声ファイルを今のプロジェクトに読み込む */
  onAudio: (files: File[]) => void
  /** WeVocalSynth のプロジェクト（.wvsp）を今のプロジェクトに読み込む */
  onWvsp: (file: File) => void
  fail: (e: unknown) => void
  /** 書き出し終わったとき（ダイアログを閉じる） */
  onExported: () => void
  /** 表示していないタブに、保存していない変更があるか（閉じる前の確認に足す） */
  anyDirty?: () => boolean
  notify: (message: string) => void
  /** 書き出したファイルの場所（ネイティブ版。通知に「場所を開く」を付ける） */
  onSavedPath?: (path: string) => void
  /** 開いたプロジェクトに入っていないプラグインがあったとき（id の一覧） */
  onMissingPlugins: (ids: string[]) => void
  /** ほかの DAW から開いて、見つからない音声があった */
  onMissingAudio: () => void
}) {
  const { t, settings } = o
  // 保存したとき（開いたとき）のプロジェクト。今と違えば変更あり（名前の後ろに *）
  const [saved, setSaved] = useState(o.project)
  const dirty = isDirty(o.project, saved)
  // 上書きする先（選ぶ画面で開いたか保存したファイル。なければ保存で選ぶ）
  const fileRef = useRef<SavedFile | null>(null)

  // 描画中に入れる（メニューの最近使用したファイルが、最初の描画から設定に合うように）
  configureFileAccess({ rememberFolder: settings.rememberFolder, startFolder: settings.startFolder, recentFiles: settings.recentFiles, pickerMode: settings.filePicker })

  const openProjectFile = async (file: File) => {
    try {
      const { project: p, missing } = await readProject(file, nativePathOf(fileRefOf(file)))
      o.onOpened(p, file.name.replace(/\.[^.]+$/, ''), fileRefOf(file) ?? null)
      if (missing) o.onMissingAudio()
      void missingFx(p).then((ids) => ids.length && o.onMissingPlugins(ids))
    } catch (e) {
      o.fail(e)
    }
  }
  const openDawFiles = async (files: File[]) => {
    try {
      const r = await importDaw(files, settings.reaperPitchMap)
      if (!r) return o.fail(new Error(t('toast.dawUnknown')))
      o.onOpened(r.project, r.name, null)
      if (r.skipped) o.notify(t('toast.dawSkipped', { n: r.skipped }))
      if (r.missing) o.onMissingAudio()
    } catch (e) {
      o.fail(e)
    }
  }
  /** プロジェクトは開き、音声は今のプロジェクトに読み込む */
  const openFiles = (files: File[]) => {
    const proj = files.find(isProjectFile)
    if (proj) return void openProjectFile(proj)
    // ほかの DAW のプロジェクト。一緒に選んだ音声は、その音声の候補にする
    if (files.some(isDawFile)) return void openDawFiles(files)
    files.filter(isWvspFile).forEach(o.onWvsp)
    const audio = files.filter((f) => !isWvspFile(f))
    if (audio.length) o.onAudio(audio)
  }
  const picker = useFilesPicker(`${PROJECT_EXT},${LEGACY_PROJECT_EXT},${WVSP_EXT},${DAW_ACCEPT},${AUDIO_ACCEPT}`, openFiles, t('file.openType'))
  const recent = useRecentFiles(
    (f) => openFiles([f]),
    (name) => o.fail(t('toast.recentMissing', { file: name })),
  )

  const save = async (asNew = false) => {
    const prev = !asNew && fileRef.current
    const target =
      (prev && (await overwriteTarget(prev, true))) ||
      (await pickSaveTarget(`${o.fileName}${PROJECT_EXT}`, 'project', { description: t('file.projectType'), mime: 'application/octet-stream', ext: PROJECT_EXT }, window, true))
    if (!target) return
    const p = o.project
    try {
      await target.write(writeProject(p, { reference: settings.referenceAudio, projectPath: nativePathOf(target.file) }))
      fileRef.current = target.file ?? fileRef.current
      setSaved(p)
      o.notify(t('toast.saved'))
    } catch (e) {
      o.fail(e)
    }
  }

  /** 書き出す音（全トラックを混ぜ、範囲があれば切り出してから仕上げを掛ける。音声、動画、フォルダーへの保存で共通。WeVocalSynth と同じ） */
  const renderFinished = async (p: Project, range: Range | null, onProgress?: (p: number) => void, signal?: AbortSignal) => {
    let mix = await renderMix(p, range ? range.end : 0, 48000, onProgress, signal)
    if (range) {
      const [s, e] = toFrames(mix, range)
      mix = { sampleRate: mix.sampleRate, channels: mix.channels.map((ch) => ch.slice(s, e)) }
    }
    return finishClip(mix, { normalize: settings.exportNormalize, fadeMs: settings.exportFadeMs })
  }

  const runExport = async (c: ExportSettings, win?: Window | null) => {
    // 保存先は作る前に選ぶ（時間がかかると、選ぶ画面を出せなくなる）
    const ext = EXPORT_EXT[c.format]
    const target = await pickSaveTarget(`${c.fileName.trim()}${ext}`, 'audio', { description: t('file.audioType'), mime: EXPORT_MIME[c.format], ext }, win ?? window)
    if (!target) return
    // 進み具合はステータスバーのゲージに出す（WeVocalSynth と同じ startJob）
    const controller = new AbortController()
    const job = startJob('export', t('job.export'), () => controller.abort())
    job.update(-1)
    try {
      // 描画を 0〜0.8、符号化を 0.8〜1 として、ゲージに出す
      const mix = await renderFinished(o.project, c.selectionOnly ? o.range : null, (v) => job.update(v * 0.8), controller.signal)
      const data = await exportAudio(mix, { ...c, sampleRate: c.sampleRate || mix.sampleRate, range: null }, (v) => job.update(0.8 + v * 0.2))
      controller.signal.throwIfAborted()
      await target.write(data)
      const savedPath = nativePathOf(target.file)
      if (savedPath) o.onSavedPath?.(savedPath)
      o.onExported()
      o.notify(t('toast.exported'))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) o.fail(e)
    } finally {
      job.end()
    }
  }

  /** 最適化したプロジェクトを、別のファイルとして保存する（今のプロジェクトとファイルは変えない） */
  const runOptimizedSave = async (opt: OptimizeOptions) => {
    const target = await pickSaveTarget(`${o.fileName}-optimized${PROJECT_EXT}`, 'project', { description: t('file.projectType'), mime: 'application/octet-stream', ext: PROJECT_EXT }, window, true)
    if (!target) return
    const controller = new AbortController()
    const job = startJob('export', t('optimize.job'), () => controller.abort())
    job.update(-1)
    try {
      const before = sourcesBytes(o.project)
      const q = await optimizeProject(o.project, opt, (v) => job.update(v), controller.signal)
      controller.signal.throwIfAborted()
      await target.write(writeProject(q, { reference: settings.referenceAudio && !opt.embedAudio, projectPath: nativePathOf(target.file) }))
      const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`
      o.notify(t('toast.optimized', { before: mb(before), after: mb(sourcesBytes(q)) }))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) o.fail(e)
    } finally {
      job.end()
    }
  }

  /** WeVocalSynth のプロジェクト（.wvsp）に書き出す（トラックごとに描画。選んだトラックがなければ全トラック） */
  const runWvspExport = async (selected: string[]) => {
    const target = await pickSaveTarget(`${o.fileName}${WVSP_EXT}`, 'wvsp', { description: t('file.wvspType'), mime: 'application/octet-stream', ext: WVSP_EXT })
    if (!target) return
    const controller = new AbortController()
    const job = startJob('export', t('job.export'), () => controller.abort())
    job.update(-1)
    try {
      const data = await exportWvsp(o.project, o.fileName, selected, (v) => job.update(v), controller.signal)
      controller.signal.throwIfAborted()
      await target.write(data)
      const savedPath = nativePathOf(target.file)
      if (savedPath) o.onSavedPath?.(savedPath)
      o.onExported()
      o.notify(t('toast.exported'))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) o.fail(e)
    } finally {
      job.end()
    }
  }

  /** ほかの DAW のプロジェクトに書き出す。加工した波形ブロックの渡し方は設定の exchangeBlocks */
  const runDawExport = async (name: string, kind: string, description: string, mime: string, ext: string, write: (signal: AbortSignal, onProgress: (v: number) => void) => Promise<{ data: Blob; note?: string }>) => {
    const target = await pickSaveTarget(name, kind, { description, mime, ext })
    if (!target) return
    const controller = new AbortController()
    const job = startJob('export', t('job.export'), () => controller.abort())
    job.update(-1)
    try {
      const { data, note } = await write(controller.signal, (v) => job.update(v))
      controller.signal.throwIfAborted()
      await target.write(data)
      const savedPath = nativePathOf(target.file)
      if (savedPath) o.onSavedPath?.(savedPath)
      o.onExported()
      o.notify(note ?? t('toast.exported'))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) o.fail(e)
    } finally {
      job.end()
    }
  }
  /** REAPER のプロジェクト（.rpp と音声ファイルの zip） */
  const runRppExport = (mode: ExchangeBlocks, fx: boolean) =>
    runDawExport(`${o.fileName}.zip`, 'rpp', t('file.rppType'), 'application/zip', '.zip', async (signal, onProgress) => {
      const r = await exportRpp(o.project, o.fileName, mode, fx, onProgress, signal)
      return { data: r.zip, note: r.skippedFx ? t('toast.exportedSkippedFx', { n: r.skippedFx }) : undefined }
    })
  /** DAWproject（.dawproject） */
  const runDawprojectExport = (mode: ExchangeBlocks, fx: boolean) =>
    runDawExport(`${o.fileName}.dawproject`, 'dawproject', t('file.dawprojectType'), 'application/zip', '.dawproject', async (signal, onProgress) => {
      const r = await exportDawproject(o.project, o.fileName, mode, fx, onProgress, signal)
      return { data: r.zip, note: r.skippedFx ? t('toast.exportedSkippedFx', { n: r.skippedFx }) : undefined }
    })

  /** 範囲（全トラックを混ぜたもの）を切り出して WAV にする。仕上げは書き出しと同じ */
  const renderRange = async (p: Project, r: Range) => encodeWav(await renderFinished(p, r))

  /** 動画の書き出し（追加機能「変換」。音は音声の書き出しと同じもの。WeVocalSynth と同じ） */
  const runVideoExport = async (v: VideoExportSettings, look: VideoLook, win?: Window | null) => {
    const ext = VIDEO_EXT[v.container]
    const target = await pickSaveTarget(`${v.fileName.trim()}${ext}`, 'video', { description: t('video.fileType'), mime: VIDEO_MIME[v.container], ext }, win ?? window)
    if (!target) return
    const controller = new AbortController()
    const job = startJob('export', t('job.export'), () => controller.abort())
    job.update(-1)
    try {
      const clip = await renderFinished(o.project, v.selectionOnly ? o.range : null, undefined, controller.signal)
      controller.signal.throwIfAborted()
      const data = await videoHost.renderVideo(clip, { ...look, container: v.container, fps: 30, kbps: 192, onProgress: (p) => job.update(p), signal: controller.signal })
      controller.signal.throwIfAborted()
      await target.write(data)
      const savedPath = nativePathOf(target.file)
      if (savedPath) o.onSavedPath?.(savedPath)
      o.onExported()
      o.notify(t('toast.exported'))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) o.fail(e)
    } finally {
      job.end()
    }
  }
  const folderFailed = (e: unknown) => (o.fail(t('folder.failed', { error: String(e) })), null)
  /** 範囲をフォルダーへ保存する（初回はフォルダーを選ぶ。名前は「プロジェクト名_連番.wav」。WeVocalSynth と同じ） */
  const saveRangeToFolder = async () => {
    if (!o.range) return
    const r = await saveToFolder('export', o.fileName, '.wav', await renderRange(o.project, o.range)).catch(folderFailed)
    if (r) o.notify(t('folder.saved', { name: r.name, folder: r.folder }))
  }
  /** 選んだ波形ブロックを、1 つずつ別のファイルにして保存する（その波形ブロックだけを鳴らした音） */
  const saveBlocksToFolder = async (ids: string[]) => {
    let last: { folder: string; name: string } | null = null
    let count = 0
    for (const b of o.project.blocks.filter((x) => ids.includes(x.id)).sort((a, c) => a.start - c.start)) {
      const only = { ...o.project, blocks: [{ ...b, mute: false }], tracks: o.project.tracks.map((tr) => (tr.id === b.track ? { ...tr, mute: false, solo: false } : tr)) }
      const saved = await saveToFolder('export', o.fileName, '.wav', await renderRange(only, { start: b.start, end: b.start + b.length })).catch(folderFailed)
      if (!saved) break
      last = saved
      count++
    }
    if (last) o.notify(t('folder.savedMany', { n: count, folder: last.folder }))
  }

  // 自動保存がオフなら、閉じる前に確かめる（オンなら次に開いたときに戻せる）
  useLeaveGuard(settings.confirmClose && !settings.autoRestore, () => dirty || !!o.anyDirty?.())

  // OS でファイルをダブルクリックして起動したとき（インストールした PWA の File Handling。vite.config.ts の file_handlers）
  const openRef = useRef(openFiles)
  openRef.current = openFiles
  useEffect(() => {
    const queue = (window as Window & { launchQueue?: { setConsumer(f: (p: { files?: { getFile(): Promise<File> }[] }) => void): void } }).launchQueue
    queue?.setConsumer((p) => {
      const handle = p.files?.[0]
      if (!handle) return
      void handle.getFile().then((f) => {
        rememberLaunched(handle, f)
        openRef.current([f])
      })
    })
    // ネイティブ版は、関連付けたファイルから起動したとき、そのファイルをネイティブ側から受け取る
    const launch = () =>
    void nativeLaunchFiles().then((files) => {
      // 場所の分かっているファイルとして覚える（上書き保存で許可を求めない）
      for (const f of files) {
        const path = nativePaths.get(f)
        if (path) rememberNativeFile(f, path)
      }
      if (files.length) openRef.current(files)
    })
    launch()
    // 起動しているときに、もう一度ファイルから起動されたとき（ネイティブ側が呼ぶ）
    ;(window as Window & { __wevocalLaunch?: () => void }).__wevocalLaunch = launch
  }, [])

  return {
    dirty,
    /** 今のプロジェクトを保存した状態とみなす（新規、復元） */
    markSaved: (p: Project) => {
      fileRef.current = null
      setSaved(p)
    },
    /** タブの切り替え用。保存の印と上書き先を取り出す、入れる */
    snapshot: () => ({ saved, file: fileRef.current }),
    restore: (r: { saved: Project; file: SavedFile | null }) => {
      fileRef.current = r.file
      setSaved(r.saved)
    },
    openFiles,
    picker,
    recent,
    save: () => void save(),
    saveAs: () => void save(true),
    exportWvsp: (selected: string[]) => void runWvspExport(selected),
    /** ほかの DAW へ書き出す（書き出しのダイアログから） */
    exportDaw: (format: DawFormat, mode: ExchangeBlocks, fx: boolean) => void (format === 'rpp' ? runRppExport(mode, fx) : runDawprojectExport(mode, fx)),
    saveOptimized: (opt: OptimizeOptions) => void runOptimizedSave(opt),
    runExport: (c: ExportSettings, win?: Window | null) => void runExport(c, win),
    runVideoExport: (v: VideoExportSettings, look: VideoLook, win?: Window | null) => void runVideoExport(v, look, win),
    /** 動画のプレビューに使う音（範囲があればその中、なければ曲の真ん中の一部。全体を描くと時間がかかるため） */
    renderPreview: () => {
      const from = o.range ? o.range.start : 0
      const to = o.range ? o.range.end : songEnd(o.project)
      const dur = Math.min(PREVIEW_SECONDS, Math.max(0.1, to - from))
      return renderMixChunk(o.project, Math.max(0, from + (to - from - dur) / 2), dur)
    },
    /** フォルダーへ保存できるブラウザか（Chrome、Edge） */
    canSaveToFolder: canSaveToFolder(),
    saveRangeToFolder: () => void saveRangeToFolder(),
    saveBlocksToFolder: (ids: string[]) => void saveBlocksToFolder(ids),
  }
}
