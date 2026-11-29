// 先を走る Worker（stream.worker.ts）と、読むだけのノード（stream.reader.worklet.ts）とのやり取りの形。時刻は曲のサンプル位置
import type { ControlEvent, NativeServer, NoteEvent } from 'wevocal-lib'
import type { Voice } from '../mixer/types'
import type { StreamSlot } from './trackStream'

/** トラックの音源（processor 方式）。音符とコントロールの時刻は曲の秒。サンプラーの音は送った音のデータ（clip）の id */
export interface StreamInstrument {
  /** 送ったソースの見分け */
  key: string
  /** registerProcessor の名前 */
  name: string
  values: Record<string, number>
  notes: NoteEvent[]
  controls: ControlEvent[]
  sample: number | null
  /** 音符の高さ → clip の id（フォルマント保持で作った音） */
  samples: Record<number, number>
}

/** 子のトラック（親の声に混ぜてから親の FX を掛ける）。音量、パン、FX、声、音源、さらに子 */
export interface StreamKid {
  gain: number
  pan: number
  slots: StreamSlot[]
  voices: Voice[]
  instrument?: StreamInstrument | null
  kids: StreamKid[]
}

/** メイン → Worker */
export type StreamMessage =
  | { type: 'init'; sampleRate: number; native?: NativeServer | null }
  /** プラグインごとに 1 回だけ送るもの（processor のソースと、processor に渡す大きいもの: wasm、VST の dll と写し） */
  | { type: 'source'; key: string; source: string; assets: Record<string, unknown> }
  | { type: 'clip'; id: number; sampleRate: number; channels: Float32Array[] }
  | { type: 'unclip'; ids: number[] }
  /**
   * トラックの今の値（初めてのときは、読むだけのノードへ送る port を付ける）。smooth は途中から始まる声をフェードインする、
   * rewind は作ってある先を捨てて作り直す（プラグインの状態だけが変わったときは作り直さない）。preroll は始める前に流す長さ（秒。余韻の長さ）
   */
  | { type: 'track'; id: string; gain: number; slots: StreamSlot[]; voices: Voice[]; instrument?: StreamInstrument | null; kids?: StreamKid[]; smooth: boolean; rewind: boolean; preroll: number; port?: MessagePort }
  | { type: 'remove'; id: string }
  /** 書き出し: トラックを 0 から frames サンプルまで一気に計算して返す（rendered） */
  | { type: 'render'; id: string; frames: number }
  /** 作り始める。pos を受け取るまでは位置を進めない（再生が始まる時刻はあとで決まる） */
  | { type: 'play'; frame: number }
  | { type: 'pos'; frame: number }
  | { type: 'stop' }

/** Worker → メイン */
export type StreamEvent =
  | { type: 'failed'; id: string; error: string }
  | { type: 'ready'; id: string }
  /** トラックの重さ（計算にかかった時間 / 音の長さ。1 を超えると間に合わない） */
  | { type: 'load'; id: string; load: number }
  | { type: 'state'; id: string; index: number; state: string }
  | { type: 'rendered'; id: string; L: Float32Array; R: Float32Array }

/** Worker → 読むだけのノード（Worker から直接） */
export type ReaderMessage = { type: 'block'; frame: number; L: Float32Array; R: Float32Array } | { type: 'drop'; from: number }

/** メイン → 読むだけのノード */
export type ReaderControl = { type: 'connect'; port: MessagePort; zero: number } | { type: 'zero'; zero: number } | { type: 'stop' }

/** 読むだけのノード → メイン */
export type ReaderEvent = { type: 'underrun'; frames: number }
