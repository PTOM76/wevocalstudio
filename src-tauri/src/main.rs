// WeVocal Studio のネイティブ版の入口（リリースではコンソールの窓を出さない）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    wevocalstudio_lib::run();
}
