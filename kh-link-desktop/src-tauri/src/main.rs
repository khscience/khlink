#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod webview_runtime;

fn main() {
    #[cfg(windows)]
    webview_runtime::prepare();
    kh_link_desktop_lib::run()
}
