// ネイティブ版で、dsp の wasm の代わりにネイティブ側（src-tauri の dsp.rs）を呼ぶ。wasm と同じ形（メモリの番地、alloc_f32、output_ptr）にまねて、worker.ts の処理をそのまま使う。
// メモリは JS の配列で持ち、頼みごとのたびに先頭から使い直す（reset）。呼び出しは同期の XHR（Worker の中）
const BASE = 'http://wevocal.localhost/dsp/'

export class NativeDsp {
  memory = { buffer: new ArrayBuffer(1 << 20) }
  /** 次に割り当てる位置（バイト）と、割り当てた大きさ（番地 → f32 の個数） */
  private top = 16
  private sizes = new Map<number, number>()
  private out = 0

  /** 頼みごとのはじめに、メモリを先頭から使い直す */
  reset() {
    this.top = 16
    this.sizes.clear()
    // 長い音の処理で広げたメモリは、次の頼みごとの前に小さく戻す（持ち続けない）
    if (this.memory.buffer.byteLength > 16 << 20) this.memory = { buffer: new ArrayBuffer(1 << 20) }
  }

  alloc_f32(len: number): number {
    const ptr = this.top
    const end = ptr + len * 4
    if (end > this.memory.buffer.byteLength) {
      const next = new ArrayBuffer(Math.max(end, this.memory.buffer.byteLength * 2))
      new Uint8Array(next).set(new Uint8Array(this.memory.buffer))
      this.memory = { buffer: next }
    }
    this.top = (end + 15) & ~15
    this.sizes.set(ptr, len)
    return ptr
  }

  free_f32(): void {}

  output_ptr(): number {
    return this.out
  }

  /** 番地の f32（割り当てた大きさの分） */
  private view(ptr: number, len = this.sizes.get(ptr) ?? 0) {
    return new Float32Array(this.memory.buffer, ptr, len)
  }

  /** ネイティブ側を呼び、結果をメモリに置いて、戻り値を返す */
  private call(name: string, args: Record<string, number>, ...inputs: Float32Array[]): number {
    const q = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]))
    const total = inputs.reduce((n, a) => n + a.length, 0)
    const body = new Float32Array(total)
    let at = 0
    for (const a of inputs) {
      body.set(a, at)
      at += a.length
    }
    const x = new XMLHttpRequest()
    x.open('POST', `${BASE}${name}?${q}`, false)
    x.responseType = 'arraybuffer'
    x.send(body)
    if (x.status !== 200) throw new Error(`native dsp ${name}: ${x.status}`)
    const res = x.response as ArrayBuffer
    const ret = new DataView(res).getFloat64(0, true)
    const out = new Float32Array(res, 8)
    this.out = this.alloc_f32(out.length)
    this.view(this.out).set(out)
    return ret
  }

  set_fast_math(on: number) {
    this.call('set_fast_math', { on })
  }
  process_planar(input: number, frames: number, channels: number, sampleRate: number, semitones: number, stretch: number, algorithm: number, preserveFormant: number, formantSemitones: number) {
    return this.call('process_planar', { frames, channels, sampleRate, semitones, stretch, algorithm, preserveFormant, formantSemitones }, this.view(input, frames * channels))
  }
  process_curve_planar(input: number, frames: number, channels: number, sampleRate: number, ratios: number, ratioCount: number, hop: number, algorithm: number, preserveFormant: number, formantSemitones: number, stretch: number) {
    return this.call('process_curve_planar', { frames, channels, sampleRate, hop, algorithm, preserveFormant, formantSemitones, stretch }, this.view(input, frames * channels), this.view(ratios, ratioCount))
  }
  segment_count(frames: number, sampleRate: number) {
    return this.call('segment_count', { frames, sampleRate })
  }
  segment_bound(frames: number, sampleRate: number, k: number, field: number) {
    return this.call('segment_bound', { frames, sampleRate, k, field })
  }
  stitch_planar(input: number, frames: number, channels: number, sampleRate: number, stretch: number) {
    return this.call('stitch_planar', { frames, channels, sampleRate, stretch }, this.view(input))
  }
  analyze_tempo(input: number, frames: number, sampleRate: number) {
    return this.call('analyze_tempo', { sampleRate }, this.view(input, frames))
  }
  split_voices_planar(input: number, frames: number, channels: number, sampleRate: number, by: number) {
    return this.call('split_voices_planar', { frames, channels, sampleRate, by }, this.view(input, frames * channels))
  }
}
