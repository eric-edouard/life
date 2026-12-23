//! life-listen as Life runs it. A hosted runner has no sound device, so nothing there is ever a call: what is shown is that
//! it says so, writes no sound, and leaves at once when Life is done with it.
#![cfg(windows)]

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
fn it_waits_writes_no_sound_and_leaves_with_its_input() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_life-listen"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_secs(3));
    assert!(child.try_wait().unwrap().is_none(), "it left by itself");
    let asked = Instant::now();
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    assert!(asked.elapsed() < Duration::from_secs(1));
    let mut wrote = vec![];
    child.stdout.take().unwrap().read_to_end(&mut wrote).unwrap();
    assert_eq!(wrote, [&[0, 0, 0, 8, 2][..], b"waiting"].concat());
}
