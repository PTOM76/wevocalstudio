// 「全般」「編集」「キーとマウス」「ファイル」の項目（名前と既定値は WeVocalSynth と同じ）
import type { KeymapOverrides } from 'pevenmui'
import type { WheelZoom } from 'wevocal-lib/react'
import type { StartFolder } from 'pevenmui/web'
import type { Action } from '../../keymap'
import type { ExchangeBlocks } from '../../exchange/exchange'
import { DEFAULT_REAPER_PITCH_MAP, type ReaperPitchMap } from '../../exchange/reaperPitch'
import type { ReaperFxPrefer } from '../../exchange/reaperBuiltin'
import type { RangeStyle } from '../../document/ProjectDocument'
import { isNative } from 'wevocal-lib'
import { check, choice, defineItems, number, value } from './define'

/** Ctrl+S で行うこと（もう一方は Ctrl+Shift+S になる） */
export type CtrlSAction = 'project' | 'export'

/** 「全般」 */
export const general = defineItems('general', {
  // 作業を自動保存し、次に開いたときに戻す
  autoRestore: check(true, { label: 'settings.autoRestore', help: 'settings.autoRestoreHelp' }),
  // 保存していない変更があれば、閉じる前に確かめる（自動保存がオフのとき）
  confirmClose: check(true, { label: 'settings.confirmClose', help: 'settings.confirmCloseHelp' }),
  // 同時に開くウィンドウの数（ウィンドウごとに自動保存を分ける。PevenMUI の windowSlot）と、上限を超えても開くか（そのウィンドウは自動保存しない）
  maxWindows: number(4, { label: 'settings.maxWindows', min: 1, max: 8, step: 1 }),
  extraWindows: check(false, { label: 'settings.extraWindows', help: 'settings.extraWindowsHelp' }),
  // 音声の出力先（'' は既定。設定画面は wevocal-lib の行）と、鳴らす音の上限（耳とスピーカーを守る）
  outputDevice: value(''),
  outputLimit: check(true, { label: 'settings.outputLimit', help: 'settings.outputLimitHelp' }),
  // 再生位置の表示の補正（ms。音が出口に着く遅れの分を、表示から引く。iPad など、位置だけ先に進んで見えるときに増やす）
  playbackOffsetMs: number(0, { label: 'settings.playbackOffsetMs', help: 'settings.playbackOffsetMsHelp', min: -300, max: 500, step: 10, unit: 'ms' }),
  outputLimitDb: number(-1, { label: 'settings.outputLimitDb', min: -24, max: 0, step: 1, unit: 'dB' }),
  // 録音の入力元（'' は既定の入力。設定画面は自前の行）と、ブラウザの音声処理（原音のまま録るので既定はオフ）
  inputDevice: value(''),
  recordEchoCancellation: check(false, { label: 'settings.recordEcho' }),
  recordNoiseSuppression: check(false, { label: 'settings.recordNoise' }),
  recordAutoGain: check(false, { label: 'settings.recordAutoGain', help: 'settings.recordHelp' }),
  // MIDI キーボードをつなぐ（弾いた音を、音源のあるトラックで鳴らす。録音待機のトラックでは MIDI ブロックに録る）。Chrome、Edge のみ
  midiInput: check(false, { label: 'settings.midiInput', help: 'settings.midiInputHelp' }),
  // 受けるチャンネル（0 はすべて）、サステインペダル（CC64）、録音の遅れの補正（ms。入力が遅れて届く分を、録る位置から引く）、録り方
  // 使う MIDI 入力の機器（'' はつないだすべて。設定画面は自前の行）
  midiDevice: value(''),
  midiChannel: number(0, { label: 'settings.midiChannel', help: 'settings.midiChannelHelp', min: 0, max: 16, step: 1 }),
  midiSustain: check(true, { label: 'settings.midiSustain' }),
  midiLatencyMs: number(0, { label: 'settings.midiLatencyMs', help: 'settings.midiLatencyMsHelp', min: 0, max: 300, step: 5, unit: 'ms' }),
  midiRecordMode: choice<'new' | 'overlay'>('new', {
    label: 'settings.midiRecordMode',
    options: [
      ['new', 'settings.midiRecordNew'],
      ['overlay', 'settings.midiRecordOverlay'],
    ],
  }),
})

/** 「編集」 */
export const edit = defineItems('edit', {
  // 元に戻せる回数（波形ブロックは元の音を指すだけなので、Synth より多くても軽い）
  historyLimit: number(200, { label: 'settings.historyLimit', min: 1, max: 1000, step: 1 }),
  // スライダー（音量、パン）をダブルクリックで既定の値に戻す
  sliderDoubleClickReset: check(true, { label: 'settings.sliderReset' }),
  // 新しい波形ブロックと分割点に付けるフェード
  defaultBlockFade: check(true, { label: 'settings.defaultBlockFade' }),
  defaultBlockFadeMs: number(10, { label: 'settings.defaultBlockFadeMs', min: 1, max: 500, step: 1, unit: 'ms' }),
  // 貼り付けと無音の挿入のあと、再生位置を入れた範囲の終わりへ移す（WeVocalSynth と同じ）
  seekAfterInsert: check(true, { label: 'settings.seekAfterInsert' }),
  // 範囲の扱い（REAPER の時間選択と同じか、従来か）
  rangeStyle: choice<RangeStyle>('keep', {
    label: 'settings.rangeStyle',
    help: 'settings.rangeStyleHelp',
    options: [
      ['keep', 'settings.rangeKeep'],
      ['classic', 'settings.rangeClassic'],
    ],
  }),
})

/** 「キーとマウス」 */
export const keys = defineItems('keys', {
  // ホイールでの拡大縮小の割り当て
  wheelZoom: choice<WheelZoom>('ctrl', {
    label: 'settings.wheelZoom',
    options: [
      ['ctrl', 'settings.wheelZoomCtrl'],
      ['wheel', 'settings.wheelZoomWheel'],
    ],
  }),
  // Ctrl+S で行うこと。もう一方は Ctrl+Shift+S になる
  ctrlS: choice<CtrlSAction>('project', {
    label: 'settings.ctrlS',
    options: [
      ['project', 'settings.ctrlSProject'],
      ['export', 'settings.ctrlSExport'],
    ],
  }),
  // 既定から変えたキーの割り当て（keymap.ts）
  keymap: value<KeymapOverrides<Action>>({}),
})

/** 「ファイル」 */
export const file = defineItems('file', {
  // 開くフォルダーと保存するフォルダーを用途ごとに覚える（Chrome、Edge。PevenMUI の fileAccess）
  rememberFolder: check(true, { label: 'settings.rememberFolder', help: 'settings.rememberFolderHelp' }),
  startFolder: choice<StartFolder>('downloads', {
    label: 'settings.startFolder',
    options: [
      ['downloads', 'settings.folderDownloads'],
      ['documents', 'settings.folderDocuments'],
      ['desktop', 'settings.folderDesktop'],
      ['music', 'settings.folderMusic'],
    ],
  }),
  recentFiles: check(true, { label: 'settings.recentFiles', help: 'settings.recentFilesHelp' }),
  // プロジェクトと自動保存に、読み込んだ音声を入れずに場所だけを書く（既定はネイティブ版で参照、PWA 版で埋め込み）
  referenceAudio: check(isNative(), { label: 'settings.referenceAudio', help: 'settings.referenceAudioHelp' }),
  // ほかの DAW（REAPER など）へ書き出すときの、加工した波形ブロックの渡し方（memo/daw-exchange.md）
  // ほかの DAW（REAPER）へ書き出すとき、FX の列も書く（VST と、ReaEQ に変える組み込みの EQ）
  exchangeFx: check(true, { label: 'settings.exchangeFx', help: 'settings.exchangeFxHelp' }),
  // 組み込みの FX の変換先（Rea 系の VST を先に試すか、JSFX を先に試すか。先の方に無ければもう一方）
  exchangeFxPrefer: choice<ReaperFxPrefer>('vst', {
    label: 'settings.exchangeFxPrefer',
    help: 'settings.exchangeFxPreferHelp',
    options: [
      ['vst', 'settings.exchangeFxPreferVst'],
      ['js', 'settings.exchangeFxPreferJs'],
    ],
  }),
  // REAPER のピッチの処理方式（Soloist、Pro など）を、読み込むときにどの処理方式にするか。画面は自前の行（SettingsPages）
  reaperPitchMap: value<ReaperPitchMap>(DEFAULT_REAPER_PITCH_MAP),
  // 既定は元の音で渡し、ピッチや速度は相手の項目に書く（相手の DAW で編集しやすく、ファイルも増えない）
  exchangeBlocks: choice<ExchangeBlocks>('original', {
    label: 'settings.exchangeBlocks',
    help: 'settings.exchangeBlocksHelp',
    options: [
      ['original', 'settings.exchangeOriginal'],
      ['changed', 'settings.exchangeChanged'],
      ['all', 'settings.exchangeAll'],
    ],
  }),
})
