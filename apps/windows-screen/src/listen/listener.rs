//! Waits for a call, captures it, waits again: one loop over the rules and Windows' sound.

use std::io::Write;
use std::process::exit;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::E_ACCESSDENIED;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};

use crate::rules::{CallGate, Endpoints, Side, State, Track, has_jumped, state_frame};
use crate::sound::{self, Source};

/// How often what was heard is read, well inside what Windows holds.
const READS_EVERY: Duration = Duration::from_millis(100);
/// How often who uses sound is asked, in seconds.
const LOOKS_EVERY: f64 = 1.0;
/// How long a side may bring nothing before it counts as not heard, in seconds: a microphone brings its silence too, and so
/// do speakers an app is playing through.
const HEARD_WITHIN: f64 = 3.0;
/// How long the last of a call may take to be written once Life is done with it.
const LEAVES_WITHIN: Duration = Duration::from_millis(900);

static IS_LEAVING: AtomicBool = AtomicBool::new(false);

pub fn run() {
    _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    std::thread::spawn(|| {
        _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        IS_LEAVING.store(true, Ordering::Relaxed);
        // A device that answers no more never keeps the sound on.
        std::thread::sleep(LEAVES_WITHIN);
        exit(0);
    });
    let mut listener = Listener::default();
    let mut looked = f64::NEG_INFINITY;
    loop {
        listener.read();
        if IS_LEAVING.load(Ordering::Relaxed) {
            listener.end();
            exit(0);
        }
        if sound::now() - looked >= LOOKS_EVERY {
            looked = sound::now();
            listener.look();
        }
        let before = SystemTime::now();
        std::thread::sleep(READS_EVERY);
        if has_jumped(before, SystemTime::now()) {
            listener.end();
        }
    }
}

#[derive(Default)]
struct Listener {
    gate: CallGate,
    capture: Option<Capture>,
    said: Option<State>,
    /// What last went wrong: a failure met again every second is one log line.
    trouble: String,
}

impl Listener {
    /// Who uses sound now, and the capture as that asks.
    fn look(&mut self) {
        let sessions = sound::sessions(|error| report(&mut self.trouble, &error));
        self.gate.see(&sessions, std::process::id(), sound::now());
        let Some(call) = self.gate.call() else {
            self.end();
            return self.say(State::Waiting);
        };
        if self.capture.is_none() {
            match Capture::new() {
                Ok(capture) => self.capture = Some(capture),
                Err(error) => report(&mut self.trouble, &error),
            }
        }
        // None: no encoder, which is not a call's doing; the next look tries again.
        let Some(capture) = &mut self.capture else { return };
        let state = capture.follow(call, self.gate.is_in_use(), &mut self.trouble);
        if state == State::NotAllowed {
            self.end();
        }
        self.say(state);
    }

    /// Everything heard since the last read, as pages.
    fn read(&mut self) {
        let Some(capture) = &mut self.capture else { return };
        match capture.read(&mut self.trouble) {
            Ok(pages) => write(&pages),
            Err(error) => {
                report(&mut self.trouble, &error);
                self.capture = None;
            }
        }
    }

    /// Ends the capture and writes what was left.
    fn end(&mut self) {
        if let Some(mut capture) = self.capture.take() {
            capture.sources.clear();
            match capture.track.finish() {
                Ok(pages) => write(&pages),
                Err(error) => report(&mut self.trouble, &error),
            }
        }
    }

    fn say(&mut self, state: State) {
        if self.said.replace(state) != Some(state) {
            write(&[state_frame(state)]);
        }
    }
}

/// One call's capture: at most one source a side.
struct Capture {
    track: Track,
    sources: Vec<Source>,
    /// When each side (`Side`) last brought sound or silence.
    heard: [f64; 2],
}

impl Capture {
    fn new() -> opus::Result<Self> {
        let now = sound::now();
        let epoch_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        Ok(Self { track: Track::new(now, epoch_ms)?, sources: vec![], heard: [now; 2] })
    }

    /// Hears the call where it is now: a headset put on, a device that failed or went silent is opened again. What it says
    /// is which side is not heard.
    fn follow(&mut self, call: &Endpoints, is_in_use: bool, trouble: &mut String) -> State {
        let now = sound::now();
        // Once the app is done with them, its devices owe nothing.
        if !is_in_use {
            self.heard = [now; 2];
        }
        let is_lost = self.heard.map(|heard| now - heard > HEARD_WITHIN);
        self.sources.retain(|source| source.endpoint == call.of(source.side) && !is_lost[source.side as usize]);
        // The microphone first: refused, the other side is not heard either.
        for side in [Side::Microphone, Side::Speakers] {
            if self.sources.iter().any(|source| source.side == side) {
                continue;
            }
            match Source::open(side, call.of(side)) {
                Ok(source) => self.sources.push(source),
                Err(error) => {
                    report(trouble, &error);
                    if side == Side::Microphone && error.code() == E_ACCESSDENIED {
                        return State::NotAllowed;
                    }
                }
            }
        }
        match is_lost {
            [true, _] => State::NoMicrophone,
            [_, true] => State::NoSpeakers,
            _ => State::Listening,
        }
    }

    fn read(&mut self, trouble: &mut String) -> opus::Result<Vec<Vec<u8>>> {
        let Self { track, sources, heard } = self;
        sources.retain(|source| match source.read(|samples, at| track.add(source.side, samples, at)) {
            Ok(is_any) => {
                if is_any {
                    heard[source.side as usize] = sound::now();
                }
                true
            }
            // Unplugged or reconfigured: the next look opens it again.
            Err(error) => {
                report(trouble, &error);
                false
            }
        });
        track.take(sound::now())
    }
}

fn report(trouble: &mut String, error: &impl std::fmt::Display) {
    let error = error.to_string();
    if *trouble != error {
        eprintln!("life-listen: {error}");
        *trouble = error;
    }
}

fn write(frames: &[Vec<u8>]) {
    let mut out = std::io::stdout().lock();
    if frames.iter().try_for_each(|frame| out.write_all(frame)).and_then(|()| out.flush()).is_err() {
        // Life gone: nobody left to hear for.
        exit(0);
    }
}
