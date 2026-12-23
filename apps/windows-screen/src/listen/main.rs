//! life-listen on Windows: the owner's calls on this PC, both sides, for Life's memory
//! (plan/2026-12-22-computer-reaches-you.md, "Sound"). Life's server runs it (`host/processes/call-sound.ts`), only while
//! he has turned listening on. It captures only while another app uses a microphone and speakers at once, and writes sound
//! alone to stdout, in the Mac helper's frames, never to a file or the network. It leaves when its input ends.

#[cfg(windows)]
mod listener;
#[cfg(windows)]
mod rules;
#[cfg(windows)]
mod sound;

fn main() {
    #[cfg(windows)]
    listener::run();
}
