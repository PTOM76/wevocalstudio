// ネイティブ版で、ピッチと速度の変更、テンポの解析、和音の分離（dsp/ の crate。wasm と同じ処理）をネイティブで動かす。
// 要求は /dsp/関数名?引数（本文は入力の f32）。答えは [f64 戻り値][f32 結果]。Worker（src/dsp/worker.ts）が wasm の代わりに呼ぶ
use std::collections::HashMap;
use wevocalstudio_dsp as dsp;

pub fn handle(_method: &str, path: &str, q: &HashMap<String, String>, body: &[u8]) -> Option<Result<Vec<u8>, String>> {
    let name = path.strip_prefix("/dsp/")?;
    let n = |k: &str| q.get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let input: Vec<f32> = body.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
    let (frames, ch, sr) = (n("frames") as usize, n("channels") as usize, n("sampleRate") as f32);
    let ret: f64 = unsafe {
        match name {
            "ping" => 1.0,
            "set_fast_math" => {
                dsp::set_fast_math(n("on") as u32);
                0.0
            }
            "process_planar" => dsp::process_planar(input.as_ptr(), frames, ch, sr, n("semitones"), n("stretch"), n("algorithm") as u32, n("preserveFormant") as u32, n("formantSemitones")) as f64,
            "process_curve_planar" => {
                let k = frames * ch;
                let ratios = input.get(k..).unwrap_or(&[]);
                dsp::process_curve_planar(input.as_ptr(), frames, ch, sr, ratios.as_ptr(), ratios.len(), n("hop"), n("algorithm") as u32, n("preserveFormant") as u32, n("formantSemitones"), n("stretch")) as f64
            }
            "segment_count" => dsp::segment_count(frames, sr) as f64,
            "segment_bound" => dsp::segment_bound(frames, sr, n("k") as usize, n("field") as u32) as f64,
            "stitch_planar" => dsp::stitch_planar(input.as_ptr(), frames, ch, sr, n("stretch")) as f64,
            "analyze_tempo" => dsp::analyze_tempo(input.as_ptr(), input.len(), sr) as f64,
            "split_voices_planar" => dsp::split_voices_planar(input.as_ptr(), frames, ch, sr, n("by") as u32) as f64,
            _ => return Some(Err(format!("unknown dsp function {name}"))),
        }
    };
    let out = dsp::take_output();
    let mut res = Vec::with_capacity(8 + out.len() * 4);
    res.extend_from_slice(&ret.to_le_bytes());
    for v in out {
        res.extend_from_slice(&v.to_le_bytes());
    }
    Some(Ok(res))
}
