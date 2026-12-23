/// Windows N has no Media Foundation: loaded at its first use, its absence is an answer (`Encoder::open`), never a
/// program Windows refuses to start.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bin=life-screen=/DELAYLOAD:mfplat.dll");
        println!("cargo:rustc-link-lib=delayimp");
    }
}
