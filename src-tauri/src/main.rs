#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    {
        // The operator window still produces the frames when covered by the projection.
        let name = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
        let mut arguments = std::env::var_os(name).unwrap_or_default();
        arguments.push(" --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling");
        std::env::set_var(name, arguments);
    }
    glitchr_lib::run();
}
