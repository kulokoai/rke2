// Windows: no console window in release. The `windows_subsystem` attribute
// must come before anything else in the crate root.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kuloko_prep_lib::run()
}
