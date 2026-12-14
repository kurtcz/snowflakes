// Native shell around the web app: the flake is grown and drawn by the page's own
// WebGPU/WebGL2 code; the plugins only add what a webview lacks (saving files,
// logging the page's console to the terminal / device log, opening the source
// repository's page from About in the system browser).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let level = if cfg!(debug_assertions) { log::LevelFilter::Info } else { log::LevelFilter::Warn };
  tauri::Builder::default()
    .plugin(tauri_plugin_log::Builder::default().level(level).build())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .run(tauri::generate_context!())
    .expect("error while running Snowflakes");
}
