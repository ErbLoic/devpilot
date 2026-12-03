// Pas de console supplémentaire en version release sous Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    devpilot_desktop_lib::run()
}
