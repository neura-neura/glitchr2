mod audio;
mod media;
mod recording;

use audio::AudioService;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(AudioService::default())
        .invoke_handler(tauri::generate_handler![
            media::scan_media_folder,
            audio::list_audio_devices,
            audio::start_audio_monitor,
            audio::update_audio_monitor,
            audio::stop_audio_monitor,
            audio::start_audio_recording,
            audio::stop_audio_recording,
            recording::finalize_recording,
        ])
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::CloseRequested { .. })
            {
                window.state::<AudioService>().stop_lossy();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build Glitchr");

    app.run(|app, event| {
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) {
            app.state::<AudioService>().stop_lossy();
        }
    });
}
