#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::process::Command;
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // The independent launchd host owns tasks; closing this window never stops it.
            // A local one-time code avoids asking the owner to open Terminal for first pairing.
            let mut url = String::from("http://127.0.0.1:4317/");
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
            if let Ok(output) = Command::new("/opt/homebrew/bin/node")
                .arg(root.join("dist/server/pair-cli.js")).output() {
                if output.status.success() {
                    let value = String::from_utf8_lossy(&output.stdout);
                    if let Some(fragment) = value.trim().split_once("#pair=").map(|(_, code)| code) {
                        if fragment.len() <= 128 && fragment.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                            url.push_str("#pair="); url.push_str(fragment);
                        }
                    }
                }
            }
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url.parse()?))
                .title("Code Anywhere").inner_size(1180.0, 810.0)
                .min_inner_size(360.0, 500.0).resizable(true).build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Code Anywhere desktop window could not start");
}
