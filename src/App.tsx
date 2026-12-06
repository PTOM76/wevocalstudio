// 画面の組み立て。上のバー、時間軸、選んだ波形ブロックの欄、ステータスバー、ダイアログ
import { isNativeApp, isStandalone } from 'pevenmui/web';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Box } from '@mui/material';
import { DockArea, NoticeMessage, revealNativePath, editBarEnabled, useAddonInstall, ContextMenu, SliderResetContext, TempoField, FULL_HEIGHT, WindowFocusContext, WindowModeContext, autoWindowMode, useConfirm, useMobileLayout, DocumentTabs } from 'pevenmui';
import StatusBar from './StatusBar';
import { useAddonFolder } from './useAddonFolder';
import AppHeader from './AppHeader';
import { DebugOverlay, reportAudioContext, countRender } from 'pevenmui/debug';
import { isMobile, openNewWindow, openWindowCount, slot } from 'pevenmui/web';
import { configurePlayback } from 'wevocal-lib';
import { UpdatePrompt, checkForUpdate, promptUpdate } from 'pevenmui/pwa';
import { AUDIO_ACCEPT, readWvsp } from 'wevocal-lib';
import { app } from './appConfig';
import AppDialogs from './AppDialogs';
import { DocContext } from './DocContext';
import { useDialogs, type DialogId } from './useDialogs';
import type { TimelineView } from './drawTimeline';
import { useTransport } from './useTransport';
import { useTouchHint } from './useTouchHint';
import AnalysisDock from './AnalysisDock';
import { useMidiFiles } from './useMidiFiles';
import OverviewMinimap from './OverviewMinimap';
import EmptyProject from './EmptyProject';
import { useBlockJobs } from './useBlockJobs';
import { viewToggles } from './viewToggles';
import { useAppSetup } from './useAppSetup';
import { buildOverview } from './overview';
import { useT } from './i18n';
import { setKeyOverrides } from './keymap';
import { f0Options, type Settings } from './settings/settings';
import LevelMeter from './LevelMeter';
import { snapGrid } from './grid';
import { emitNote } from './pianoRoll/noteBus';
import { addWvspTracks, isMidiBlock, midiBlocks, type MidiBlock, newId, newProject, songEnd, visibleTracks } from './project';
import { AHEAD } from './anticipate';
import { isBlank } from './projectTabs';
import { useProjectTabs } from './useProjectTabs';
import Timeline, { useHeaderWidth } from './Timeline';
import Toolbar from './Toolbar';
import Transport from './Transport';
import { useActions } from './useActions';
import { useProject, type DropAt } from './useProject';
import { isProjectLike, useProjectFile } from './useProjectFile';
import { useTempoDetect } from './useTempoDetect';
import { useExtract } from './useExtract';
import BlockEditBar from './BlockEditBar';
import { CONVERTER_ADDON } from 'wevocalconverter/host';
import { useMidiInput } from './useMidiInput';
import { useRecorder } from './useRecorder';
import { useAutosave } from './useAutosave';
import { useScreensetMenu } from './useScreensetMenu';
import { usePlayerSync } from './usePlayerSync';
import { releasePitchCache } from './dsp/pitch';

/** 今動いている版 */
const BUILD = `${__APP_VERSION__} (${__APP_COMMIT__})`;

const openExternal = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

// デバッグ表示に AudioContext の状態を出す（iPhone で音が出ないときの調査。WeVocalSynth と同じ）
configurePlayback({ report: reportAudioContext });

export default function App(p: { settings: Settings; onSettingsChange: (patch: Partial<Settings>) => void }) {
  countRender('App');
  const t = useT();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const screensets = useScreensetMenu({ showAnalysis: (on) => p.onSettingsChange({ showAnalysis: on }) });
  // キーの割り当ては設定から（描く前に入れる。メニューとツールチップの表記もこれを使う）
  setKeyOverrides(p.settings.keymap, p.settings.ctrlS);
  const mobile = useMobileLayout();
  const { width: header, bar: headerBar, collapsed: headerCollapsed, toggle: toggleHeader } = useHeaderWidth();
  useAppSetup(p.settings, p.onSettingsChange);
  const addonFolderNotice = useAddonFolder(p.settings.addonFolder);
  const doc = useProject({ algorithm: p.settings.algorithm, preserveFormant: p.settings.preserveFormant, historyLimit: p.settings.historyLimit, defaultFade: p.settings.defaultBlockFade ? p.settings.defaultBlockFadeMs / 1000 : 0, defaultBpm: p.settings.defaultBpm, rangeStyle: p.settings.rangeStyle });
  const { project, selected } = doc;
  const setSelected = doc.select;
  // 選んでいるトラック（複数。最後に選んだものが「選んでいるトラック」で、貼り付けや録音の先）
  const { selectedTracks, selectTracks: setSelectedTracks, range, setRange } = doc;
  const [selectMode, setSelectMode] = useState(false);
  const selectedTrack = selectedTracks[selectedTracks.length - 1] ?? null;
  const setSelectedTrack = (id: string | null) => setSelectedTracks(id ? [id] : []);
  const [view, setView] = useState<TimelineView>({ scroll: 0, pps: 50 });
  const [timelineWidth, setTimelineWidth] = useState(0);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // 何もない所の右クリックのメニュー（押した所の時刻とトラック）
  // エンベロープの道具（ペンなら、波形ブロックのどこを押しても点を足す。既定は選択で、線と点だけを触る）と、線や点の右クリックのメニュー
  const [envPen, setEnvPen] = useState(false);
  const [envAt, setEnvAt] = useState<{ block: string; index: number; x: number; y: number } | null>(null);
  const envKind = p.settings.envelope ? 'volume' : p.settings.pitchEnvelope ? 'pitch' : null;
  const [emptyAt, setEmptyAt] = useState<{ kind: 'lane' | 'ruler'; time: number; track: string | null; x: number; y: number; marker?: string } | null>(null);
  // 「ここに読み込む」の行き先（ファイルを選んだら使う）
  const importTarget = useRef<DropAt | undefined>(undefined);
  // プロパティを開いている波形ブロック（複数なら一括で変える）
  const [fileName, setFileName] = useState('untitled');
  // ピッチや速度を変えた音ができるたびに増やす（解析の欄が作り直した音で解析し直す）
  const [madeVersion, setMadeVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 書き出したファイルの場所（ネイティブ版）と、その通知
  const savedPath = useRef<string | null>(null);
  const [exported, setExported] = useState<{ message: string; path: string } | null>(null);
  // 起動時の復元が終わるまでは自動保存しない（空のプロジェクトで前回の作業を上書きしないように）
  const [restored, setRestored] = useState(false);
  // ダイアログの開閉（PevenMUI の useDialogs。WeVocalSynth と同じ）。描画は AppDialogs.tsx
  const dialogs = useDialogs();
  // 非同期の処理の後で、ダイアログがまだ開いているかを見るための最新の状態
  const dialogsRef = useRef(dialogs);
  dialogsRef.current = dialogs;
  const audioInput = useRef<HTMLInputElement>(null);
  // 時間軸に出すのは見えているトラックだけ（たたんだ親の子孫は隠す）
  const shown = useMemo(() => ({ ...project, tracks: visibleTracks(project) }), [project]);
  const moveVisibleTrack = (id: string, visibleTo: number) => {
    const visible = shown.tracks;
    const before = visible[visibleTo];
    const fullTo = before ? project.tracks.findIndex((tr) => tr.id === before.id) : project.tracks.length;
    doc.reorderTrack(id, fullTo);
  }
  // ミニマップ（全体を縮めた波形。WeVocalSynth と同じ部品）
  // 作り直しは操作のあとに回す（ドラッグの途中で固まらないように）
  const deferredProject = useDeferredValue(project);
  // 出していないときは作らない（全ブロックを走査するため）
  const overview = useMemo(() => (p.settings.showMinimap ? buildOverview(deferredProject) : null), [deferredProject, p.settings.showMinimap]);
  const end = songEnd(project);

  const fail = (e: unknown) => setError(String(e));

  // 再生と編集カーソル（src/useTransport.ts）。録音の側が play を使うので、録音を止める手段はあとから入れる
  const recorderRef = useRef<{ recording: boolean; stop: () => void } | null>(null);
  const { player, playing, setPlaying, cursor, setCursor, playPos, setPlayPos, repeat, setRepeat, livePos, startAt, play, playRoll, pause, stop, moveCursor, seek } = useTransport({ project, range, setRange, fail, anticipativeFx: p.settings.anticipativeFx, recorder: recorderRef });
  // 音を作る処理の負荷（FX のダイアログに出す）
  const [renderLoad, setRenderLoad] = useState<number | null>(null);
  useEffect(() => {
    player.current.onLoad = setRenderLoad;
    // プラグインが保存したい状態を、FX の項目に入れる（操作ではないので履歴には積まない）
    player.current.onFxState = doc.setFxState;
    // 先を計算する方式で、FX が重くて間に合わないトラックを知らせる
    player.current.onOverload = (track) => setNotice(t('toast.streamOverload', { track }));
  }, [doc.setFxState, t]);
  // 重いプラグインを先に計算して鳴らすか（設定）
  // ネイティブ版は VST をネイティブ側で動かすため、先に計算する方式を常に使う（ネイティブの VST は先を走る方式の Worker から呼ぶ）
  player.current.anticipative = p.settings.anticipativeFx;
  player.current.chunkCacheMb = p.settings.anticipativeCacheMb;
  player.current.warmWhileStopped = p.settings.anticipateWhileStopped;
  player.current.streamWorkers = p.settings.streamWorkers;
  player.current.gauge.label = p.settings.showAnticipateGauge ? (kind, track) => t(kind === 'warm' ? 'job.anticipateWarm' : 'job.anticipateAhead', { track, sec: AHEAD }) : null;
  player.current.offsetMs = p.settings.playbackOffsetMs;

  // 追加機能の導入の確かめ（動画の書き出し。PevenMUI）
  const addonInstall = useAddonInstall();
  // ボーカル抽出と楽器ごとの分離（extractor の host.ts。WeVocalSynth と共通）
  const { bake, freeze } = useBlockJobs({ doc, t, fail, notify: setNotice });
  const extract = useExtract({ doc, settings: p.settings, fail, notify: setNotice });
  // テンポの解析（候補、BPM の設定）
  const tempo = useTempoDetect({ project, selected, updateTempo: doc.updateTempo, fail, notify: setNotice, tempoChange: p.settings.tempoChange, onTempoChanges: (sections) => dialogs.open('tempoChange', sections) });

  // 録音（再生位置から、ほかのトラックを鳴らしながら録る）
  const { recording: audioRecording, midiRec, onMidiNote, live, toggleRecord, stopRecord } = useRecorder({ project, doc, selectedTrack, cursor, settings: p.settings, play, stopPlayer: () => (player.current.stop(), setPlaying(false)), position: () => player.current.position(), fail });
  // 音を録っているか、弾いた音符（MIDI）を録っているか
  const recording = audioRecording ?? (midiRec ? true : null);
  recorderRef.current = { recording: !!recording, stop: () => void stopRecord() };

  // MIDI キーボード: 弾いた音を、録音待機（なければ選んでいる、音源のある最初の）トラックの音源で鳴らす。録音中は MIDI ブロックに録る
  useMidiInput({
    enabled: p.settings.midiInput,
    device: p.settings.midiDevice,
    channel: p.settings.midiChannel,
    sustain: p.settings.midiSustain,
    onNote: (pitch, vel, on) => {
      // 開いているピアノロールのステップ入力にも渡す
      emitNote(pitch, vel, on);
      const tracks = project.tracks.filter((tr) => tr.instrument);
      // ピアノロールを開いているときは、そのブロックのトラック（画面の鍵盤と同じ）
      const rollId = dialogs.arg<string>('pianoRoll');
      const rollTrack = rollId ? midiBlocks(project).find((b) => b.id === rollId)?.track : undefined;
      const target = tracks.find((tr) => tr.id === rollTrack) ?? tracks.find((tr) => tr.armed) ?? tracks.find((tr) => tr.id === selectedTrack) ?? tracks[0];
      if (!target) return;
      void player.current.monitorNote(project, target.id, pitch, vel, on);
      onMidiNote(pitch, vel, on);
    },
    fail,
  });

  // 何もない状態で最初に読み込んだ音からは、テンポを自動で解析する（設定）
  const load = (files: File[], at?: DropAt) => {
    const first = project.blocks.length === 0;
    return doc
      .addFiles(files, at)
      .then((added) => (first && p.settings.autoTempo && added[0] ? tempo.detectClip(added[0].clip) : undefined))
      .catch(fail);
  };

  const files = useProjectFile({
    t,
    settings: p.settings,
    project,
    fileName,
    range,
    // 何もしていないタブはそのまま置き換え、使っているタブなら、新しいタブで開く
    onOpened: (proj, name, file) => (isBlank(project, files.dirty) ? tabs.replaceActive(proj, name, file) : tabs.add(proj, name, file, 'history.open')),
    anyDirty: () => tabs.anyDirty(),
    onAudio: (list) => void load(list),
    onWvsp: (file) =>
      void readWvsp(file)
        .then((r) => doc.apply((q) => addWvspTracks(q, file.name.replace(/\.[^.]+$/, ''), r.tracks.map((t) => ({ name: t.info.name, clip: t.edited })), cursor)))
        .catch(fail),
    fail,
    // 書き出したファイルの場所が分かれば（ネイティブ版）、通知に「場所を開く」を付ける
    notify: (message) => {
      const path = savedPath.current;
      savedPath.current = null;
      if (path) setExported({ message, path });
      else setNotice(message);
    },
    onSavedPath: (path) => (savedPath.current = path),
    onMissingPlugins: (ids) => dialogs.open('missingPlugins', ids),
    onMissingAudio: () => dialogs.open('missingAudio'),
    onExported: () => dialogs.close('export'),
  });

  const tabs = useProjectTabs({ store: doc.store, files, name: fileName, setName: setFileName, cursor, setCursor, view, setView, stop, dirty: files.dirty });
  // タイトルにプロジェクトの名前を出す（WeVocalSynth と同じ。インストールした PWA とネイティブ版は窓のタイトルバーにアプリの名前があるので、名前だけ）
  useEffect(() => {
    const name = `${files.dirty ? '* ' : ''}${fileName}`
    // ネイティブ版は「プロジェクト名 - アプリ名」（インストールした PWA は窓がアプリ名を付けるので名前だけ）
    document.title = !fileName ? 'WeVocal Studio' : isStandalone() && !isNativeApp() ? name : `${name} - WeVocal Studio`
  }, [fileName, files.dirty]);
  // 閉じたタブの音（ピッチを変えた音、先に計算した音）を残さない。開いているタブの分は、要るときに作り直す
  const releaseCaches = () => {
    releasePitchCache();
    player.current.releaseCaches();
  };
  const closeTab = (id: string) =>
    void (tabs.dirtyOf(id) ? confirm({ message: t('confirm.discard'), okLabel: t('confirm.discardOk'), danger: true }) : Promise.resolve(true)).then((ok) => {
      if (!ok) return;
      tabs.close(id, () => newProject(p.settings.defaultBpm));
      releaseCaches();
    });
  const midiFiles = useMidiFiles({ project, fileName, t, notify: setNotice, fail, onPending: (m) => dialogs.open('midiImport', m) });
  const { menus, blockMenu, emptyMenu, envelopeMenu, commands } = useActions({
    envKind,
    envPen,
    setEnvPen,
    seekAfterInsert: p.settings.seekAfterInsert,
    doc,
    cursor,
    playing,
    defaultFade: p.settings.defaultBlockFade ? p.settings.defaultBlockFadeMs / 1000 : 0,
    rangeStyle: p.settings.rangeStyle,
    play,
    stop,
    pause,
    repeat,
    recording: !!recording,
    detectTempo: () => void tempo.detect(),
    toggleRecord,
    toggleRepeat: () => setRepeat((r) => !r),
    seek,
    moveCursor,
    gridStep: () => snapGrid(p.settings.grid, project.tempo, view.pps, p.settings.gridDivision, project.markers, cursor).step,
    // 何もしていないタブは置き換え、使っているタブは残して、新しいタブにする
    newProject: () => {
      if (isBlank(project, files.dirty)) {
        tabs.replaceActive(newProject(p.settings.defaultBpm), 'untitled', null, 'history.new');
        releaseCaches();
      } else tabs.add(newProject(p.settings.defaultBpm), 'untitled');
    },
    fit: (from, to) => {
      // 両端に少し余白を残す
      const len = Math.max(0.1, to - from);
      const pps = Math.min(2000, Math.max(2, (timelineWidth * 0.9) / len));
      setView({ pps, scroll: Math.max(0, from - (len * 0.05)) });
    },
    playAt: (at) => {
      setCursor(at);
      startAt(at);
    },
    end,
    openDialog: (id, arg) => dialogs.open(id, arg),
    // 動画の書き出し: 追加機能「変換」を確かめ、プレビューに使う音を作ってから開く
    exportWvsp: () => files.exportWvsp(selectedTracks),
    exportRpp: () => dialogs.open('dawExport', 'rpp'),
    exportDawproject: () => dialogs.open('dawExport', 'dawproject'),
    assignMissingAudio: () => dialogs.open('missingAudio'),
    saveOptimized: () => dialogs.open('optimize', selected),
    exportVideo: () =>
      void (async () => {
        if (!(await addonInstall.ensure(CONVERTER_ADDON))) return;
        // 全体のミックスは時間がかかるので、無音の仮の音で先に開き、できたら差し替える
        dialogs.open('video', { sampleRate: 48000, channels: [new Float32Array(48000)] });
        const clip = await files.renderPreview();
        if (dialogsRef.current.isOpen('video')) dialogs.open('video', clip);
      })().catch(fail),
    bake: (ids) => void bake(ids),
    extract: { vocals: (id) => void extract.splitVocals(id), lead: (id) => void extract.splitLead(id), instruments: (id) => void extract.splitInstruments(id), voices: (id, by) => void extract.splitVoices(id, by) },
    voiceSplit: p.settings.showVoiceSplit,
    missingAudio: project.sources.some((s) => s.missing),
    newWindow: () =>
      void openWindowCount().then((n) => (n >= p.settings.maxWindows && !p.settings.extraWindows ? setNotice(t('window.limit', { n: p.settings.maxWindows })) : openNewWindow())),
    zoom: (f) => setView((v) => ({ ...v, pps: Math.min(2000, Math.max(2, v.pps * f)) })),
    // 選んでいるものの中を開いたら、選んでいるもの全部を一括で
    openProperties: (id: string) => dialogs.open('block', selected.includes(id) ? selected : [id]),
    openFile: files.picker.open,
    importFiles: () => {
      importTarget.current = undefined;
      audioInput.current?.click();
    },
    ...midiFiles,
    importAt: (time, track) => {
      importTarget.current = track ? { track, start: time } : undefined;
      audioInput.current?.click();
    },
    save: files.save,
    saveAs: files.saveAs,
    folder: files.canSaveToFolder ? { saveRange: files.saveRangeToFolder, saveBlocks: files.saveBlocksToFolder } : null,
    recent: files.recent,
    openExport: () => dialogs.open('export'),
    openSettings: () => dialogs.open('settings'),
    openHistory: () => dialogs.open('history'),
    ...viewToggles(p.settings, p.onSettingsChange),
    screensetMenu: screensets.menu,
    help: {
      guide: () => openExternal(`${app.repository}/blob/main/docs/MANUAL.md`),
      shortcuts: () => dialogs.open('shortcuts'),
      // 新しい版があれば右下の通知から更新できる。ここでは結果だけを知らせる（WeVocalSynth と同じ）
      checkUpdate: () =>
        void checkForUpdate().then((r) => {
          if (r.kind === 'found') return promptUpdate(r.build);
          if (r.kind === 'failed') return fail(t('toast.updateFailed'));
          setNotice(t(r.kind === 'latest' ? 'toast.updateLatest' : 'toast.updateUnsupported'));
        }),
      licenses: () => dialogs.open('licenses'), about: () => dialogs.open('about') },
  })

  // 起動時の復元と自動保存（WeVocalSynth と同じ）
  useAutosave({ project, fileName, autoRestore: p.settings.autoRestore && slot !== null, referenceAudio: p.settings.referenceAudio, tabs, fail, notify: setNotice, onMissingPlugins: (ids) => dialogs.open('missingPlugins', ids), onMissingAudio: () => dialogs.open('missingAudio'), onRestored: () => setRestored(true), restored });
  // 再生中の同期（範囲の終わりで止める、変更の反映、ピッチを変えた音の準備と進み具合）
  usePlayerSync({ player: player.current, project, cursor, playing, range, repeat, end, setPlayPos, setPlaying, fail, onMade: () => setMadeVersion((v) => v + 1) });

  // 波形ブロックか範囲を選んでいるとき、編集のボタンの列（設定で、スマホとタブレットだけか、すべてか、出さないかを選ぶ）。パソコンはツールバーの下、スマホは波形マップの下
  const touchLike = mobile || isMobile();
  const editBarOn = editBarEnabled(p.settings.editBar, touchLike);
  const hasBlocks = project.blocks.length > 0;
  useTouchHint(touchLike, hasBlocks, t, setNotice);
  const editBar = editBarOn && (selected.length > 0 || range) ? <BlockEditBar commands={commands} mode={selected.length > 0 ? (selected.every((id) => midiBlocks(project).some((b) => b.id === id)) ? 'midi' : 'block') : 'range'} top={!touchLike} /> : null;

  return (
    // 設定などのダイアログを、PC では別のウィンドウに出す（WeVocalSynth と同じ）
    <WindowModeContext.Provider value={p.settings.dialogWindow === 'auto' ? autoWindowMode() : p.settings.dialogWindow}>
    {/* 開いている窓をもう一度開こうとしたら手前に出す（窓の名前はダイアログの名前と同じ。道具と解析は tool- を付ける） */}
    <WindowFocusContext.Provider value={(name) => dialogs.openCount(name.replace(/^tool-/, '') as DialogId)}>
    <SliderResetContext.Provider value={p.settings.sliderDoubleClickReset}>
    <DocContext.Provider value={doc}>
    <Box
      sx={{ height: FULL_HEIGHT, display: 'flex', flexDirection: 'column', overflow: 'hidden', bgcolor: 'background.default' }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        files.openFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <AppHeader menus={menus} canUndo={doc.canUndo} canRedo={doc.canRedo} onUndo={doc.undo} onRedo={doc.redo} projectName={fileName} dirty={files.dirty} />
      {tabs.tabs.length > 1 && <DocumentTabs tabs={tabs.tabs} activeId={tabs.active} onSelect={tabs.select} onClose={closeTab} onMove={tabs.move} onAdd={commands.newProject.run} labels={{ close: t('tabs.close'), add: t('tabs.add') }} />}
      <Toolbar
        follow={p.settings.followPlayhead}
        snap={p.settings.snap}
        envelope={p.settings.envelope}
        onEnvelope={commands.envelope.run}
        pitchEnvelope={p.settings.pitchEnvelope}
        onPitchEnvelope={commands.pitchEnvelope.run}
        envKind={envKind}
        envPen={envPen}
        onEnvPen={setEnvPen}
        canEnvReset={commands.envelopeReset.enabled !== false}
        onEnvReset={commands.envelopeReset.run}
        canCut={commands.cut.enabled !== false}
        canPaste={commands.paste.enabled !== false}
        hasBlocks={selected.length > 0}
        hasRange={!!range}
        canSplit={commands.split.enabled !== false}
        canDuplicate={commands.duplicate.enabled !== false}
        canDelete={commands.delete.enabled !== false}
        canProperties={commands.properties.enabled !== false}
        canTrimRange={commands.trimRange.enabled !== false}
        onSplit={commands.split.run}
        onDuplicate={commands.duplicate.run}
        onDelete={commands.delete.run}
        onProperties={commands.properties.run}
        onTrimRange={commands.trimRange.run}
        onClearSelection={commands.clearRange.run}
        onFollow={commands.follow.run}
        onSnap={commands.snap.run}
        onZoom={(f) => setView((v) => ({ ...v, pps: Math.min(2000, Math.max(2, v.pps * f)) }))}
        onCut={commands.cut.run}
        onCopy={commands.copy.run}
        onPaste={commands.paste.run}
        selectMode={selectMode}
        selectionCount={selectedTracks.length || selected.length}
        showSelectMode={touchLike}
        onToggleSelectMode={() => {
          if (!selectMode && selected.length > 0) setSelectedTracks([]);
          setSelectMode(!selectMode);
          if (p.settings.rangeStyle === 'classic') setRange(null);
        }}
      />
      {!touchLike && editBar}
      <input ref={audioInput} type="file" accept={AUDIO_ACCEPT} multiple hidden onChange={(e) => void load(Array.from(e.target.files ?? []), importTarget.current).finally(() => (e.target.value = ''))} />
      {files.picker.input}

      {/* ドックの欄は、上、左、右、下の端に置ける。左と右は、中央（時間軸、下の欄、解析の欄、ミニマップ）と同じ高さで並べる */}
      {!mobile && <DockArea edge="top" />}
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
      {!mobile && <DockArea edge="left" />}
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
      <Timeline
        project={shown}
        tree={project}
        onTrackOp={(op, id) => {
          if (op === 'addSubtrack') setSelectedTrack(doc.addSubtrack(id));
          else if (op === 'indent') doc.indentTrack(id);
          else doc.outdentTrack(id);
        }}
        onMoveTrack={moveVisibleTrack}
        cursor={cursor}
        livePos={livePos}
        recording={!!recording}
        live={live}
        follow={p.settings.followPlayhead}
        onCursor={moveCursor}
        selectedTrack={selectedTrack}
        onSelectTrack={setSelectedTrack}
        selectMode={selectMode}
        classicRange={p.settings.rangeStyle === 'classic'}
        onSeek={seek}
        headerWidth={header}
        headerBar={headerBar}
        headerCollapsed={headerCollapsed}
        wheelZoom={p.settings.wheelZoom}
        onToggleHeader={toggleHeader}
        onDropFiles={(list, at) => (list.some(isProjectLike) ? files.openFiles(list) : void load(list, at))}
        onBlockMenu={(_, x, y) => setMenuAt({ x, y })}
        onEmptyMenu={(kind, time, track, x, y, marker) => setEmptyAt({ kind, time, track, x, y, marker })}
        onCopyBlocks={(blocks) => {
          void doc.insertBlocks(blocks.filter((b): b is Exclude<typeof b, MidiBlock> => !isMidiBlock(b)));
          for (const b of blocks.filter(isMidiBlock)) doc.addMidiBlock({ ...b, id: newId() });
        }}
        onMarkerEdit={(id) => dialogs.open('marker', id)}
        onProperties={(id) => dialogs.open('block', selected.includes(id) ? selected : [id])}
        onFx={(id) => dialogs.open('fx', id)}
        meter={p.settings.showMeters ? player.current.meter : undefined}
        masterMeter={p.settings.showMeters ? player.current.masterMeters : undefined}
        onFreezeTrack={freeze}
        onTrackProperties={(ids) => dialogs.open('trackProperties', ids)}
        onSends={(id) => dialogs.open('sends', id)}
        onRemoveTrack={(id) => {
          doc.removeTrack(id);
          setSelected([]);
        }}
        view={view}
        snap={p.settings.snap}
        playing={playing}
        grid={p.settings.grid}
        division={p.settings.gridDivision}
        envKind={envKind}
        envPen={envPen}
        onEnvMenu={(block, index, x, y) => setEnvAt({ block, index, x, y })}
        envelopeRange={p.settings.envelopeRange}
        pitchEnvelopeRange={p.settings.pitchEnvelopeRange}
        autoEdit={p.settings.autoEdit}
        onMidiEdit={(id) => dialogs.open('pianoRoll', id)}
        onView={setView}
        onWidth={setTimelineWidth}
        madeVersion={madeVersion}
        pendingLabel={t('status.pitchBlock')}
      />
      {/* 何も置いていないときの案内（開く、音を作る、録音、最近使用したファイル。部品は PevenMUI の EmptyState。WeVocalSynth と同じ）。時間軸の操作は妨げない */}
      {project.blocks.length === 0 && !midiBlocks(project).length && project.tracks.length <= 1 && !recording && (
        <EmptyProject headerWidth={header} onChoose={commands.import.run} onSynth={commands.synth.run} onRecord={commands.record.run} recent={files.recent} />
      )}
      </Box>
      {!mobile && <DockArea edge="bottom" />}
      {p.settings.showAnalysis && (
        <AnalysisDock
          onClose={() => p.onSettingsChange({ showAnalysis: false })}
          f0={f0Options(p.settings)}
          flattenStrength={p.settings.flattenStrength}
          view={view}
          headerWidth={header}
          version={madeVersion}
        />
      )}
      {overview && project.blocks.length > 0 && (
        <OverviewMinimap overview={overview} view={view} width={timelineWidth} range={range} scrollTo={(start) => setView((v) => ({ ...v, scroll: Math.max(0, start) }))} position={playPos ?? cursor} livePosition={() => livePos() ?? cursor} playing={playing} showPlayhead={p.settings.minimapPlayhead} />
      )}
      </Box>
      {!mobile && <DockArea edge="right" />}
      </Box>
      {touchLike && editBar}
      <Transport
        playing={playing}
        position={playPos ?? cursor}
        livePosition={() => livePos() ?? cursor}
        onSeek={seek}
        meter={p.settings.showMeters ? <LevelMeter source={player.current.masterMeters} rows={2} width={96} height={7} label={t('meter.master')} /> : null}
        end={end}
        repeat={repeat}
        recording={!!recording}
        onRecord={toggleRecord}
        tempo={project.tempo}
        onTempo={(patch) => doc.updateTempo(patch)}
        division={p.settings.gridDivision}
        onDivision={(gridDivision) => p.onSettingsChange({ gridDivision })}
        onToStart={() => seek(0)}
        onStop={stop}
        onPause={() => (playing ? pause() : play())}
        onRepeat={() => setRepeat((r) => !r)}
        onToEnd={() => seek(end)}
      />
      <ContextMenu position={menuAt} entries={blockMenu} onClose={() => setMenuAt(null)} />
      <ContextMenu position={envAt} entries={envAt ? envelopeMenu(envAt.block, envAt.index) : []} onClose={() => setEnvAt(null)} />
      <ContextMenu position={emptyAt} entries={emptyAt ? emptyMenu(emptyAt.kind, emptyAt.time, emptyAt.track, emptyAt.marker) : []} onClose={() => setEmptyAt(null)} />
      <AppDialogs dialogs={dialogs} settings={p.settings} onSettingsChange={p.onSettingsChange} doc={doc} fileName={fileName} onRenameProject={setFileName} onExport={files.runExport} onOptimize={files.saveOptimized} onVideoExport={files.runVideoExport} onDawExport={files.exportDaw} fail={fail} notify={setNotice} cursor={cursor} prepareSeparate={extract.prepareSeparate} ensure={addonInstall.ensure} playing={playing} position={() => player.current.position()} onTogglePlay={() => (playing ? pause() : play())} onPlayRange={playRoll} repeat={repeat} onRepeat={setRepeat} onSeek={seek} load={renderLoad} onPreview={(track, pitch, vel, on) => void player.current.monitorNote(project, track, pitch, vel, on)} />

      {!mobile && p.settings.showStatusBar && (
        <StatusBar
          fileName={fileName}
          dirty={files.dirty}
          onRename={setFileName}
          duration={Math.max(end, range?.end ?? 0)}
          onQuickSave={files.canSaveToFolder ? files.saveRangeToFolder : undefined}
          sampleRate={48000}
          tracks={project.tracks.length}
          range={range}
          onRange={setRange}
          tempo={<TempoField bpm={project.tempo.bpm} candidates={tempo.candidates} analyzing={tempo.analyzing} onChange={tempo.setBpm} onInput={(bpm) => (p.settings.tempoStretch ? doc.stretchTempo(bpm) : tempo.setBpm(bpm))} onAnalyze={() => void tempo.detect()} labels={{ tap: t('tempo.tap'), tapHint: t('tempo.tapHint'), candidates: t('tempo.candidates'), analyze: t('tempo.analyze'), analyzing: t('tempo.analyzing') }} />}
          bpm={project.tempo.bpm}
        />
      )}

      <NoticeMessage message={error === null ? null : { severity: 'error', message: t('error.failed', { error }) }} onClose={() => setError(null)} autoHideMs={8000} />
      {confirmDialog}
      {screensets.dialog}
      {extract.dialog}
      {addonInstall.dialog}
      {addonFolderNotice}
      {p.settings.showDebug && <DebugOverlay build={BUILD} extra={() => player.current.debugLines()} />}
      <UpdatePrompt build={BUILD} devUpdates={p.settings.devUpdates} />
      <NoticeMessage message={exported ? { severity: 'info', message: exported.message, actions: [{ label: t('toast.reveal'), onClick: () => revealNativePath(exported.path) }] } : null} onClose={() => setExported(null)} vertical={touchLike ? 'top' : 'bottom'} horizontal={touchLike ? 'center' : 'left'} />
      <NoticeMessage message={notice ? { severity: 'info', message: notice } : null} onClose={() => setNotice(null)} vertical={touchLike ? 'top' : 'bottom'} horizontal={touchLike ? 'center' : 'left'} />
    </Box>
    </DocContext.Provider>
    </SliderResetContext.Provider>
    </WindowFocusContext.Provider>
    </WindowModeContext.Provider>
  );
}
