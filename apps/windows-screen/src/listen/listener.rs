//! Waits for a call, captures it, waits again: one loop over the rules and Windows' sound.

use std::collections::BTreeSet;
use std::io::Write;
use std::process::exit;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::E_ACCESSDENIED;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};

use crate::rules::{CallGate, Hearing, Place, Side, State, Track, has_jumped, state_frame, state_of};
use crate::sound::{self, Source};

/// How often what was heard is read, well inside what Windows holds.
const READS_EVERY: Duration = Duration::from_millis(100);
/// How often who uses sound is asked, in seconds.
const LOOKS_EVERY: f64 = 1.0;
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
    let mut turned = SystemTime::now();
    loop {
        // Before anything is read: whatever the last turn was doing when the computer slept.
        let now = SystemTime::now();
        if has_jumped(turned, now) {
            listener.end();
        }
        turned = now;
        listener.read();
        if IS_LEAVING.load(Ordering::Relaxed) {
            listener.end();
            exit(0);
        }
        if sound::now() - looked >= LOOKS_EVERY {
            looked = sound::now();
            listener.look();
        }
        std::thread::sleep(READS_EVERY);
    }
}

#[derive(Default)]
struct Listener {
    gate: CallGate,
    capture: Option<Capture>,
    said: Option<State>,
    /// What went wrong since the state last changed: a failure met again every second is one log line.
    trouble: BTreeSet<String>,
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
        let state = capture.follow(call, &mut self.trouble);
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
            capture.devices.clear();
            match capture.track.finish() {
                Ok(pages) => write(&pages),
                Err(error) => report(&mut self.trouble, &error),
            }
        }
    }

    fn say(&mut self, state: State) {
        // Refused stays said once that call is over, until one is heard.
        let is_known = self.said == Some(state) || (self.said, state) == (Some(State::NotAllowed), State::Waiting);
        if !is_known {
            self.said = Some(state);
            self.trouble.clear();
            write(&[state_frame(state)]);
        }
    }
}

/// One call's capture.
struct Capture {
    track: Track,
    devices: Vec<Device>,
}

/// A device of the call. Its source is None until it opens, and once it fails.
struct Device {
    endpoint: String,
    hearing: Hearing,
    source: Option<Source>,
}

impl Capture {
    fn new() -> opus::Result<Self> {
        let epoch_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        Ok(Self { track: Track::new(sound::now(), epoch_ms)?, devices: vec![] })
    }

    /// Hears the call where it is now: a headset put on, a device that failed or went silent is opened again. What it says
    /// is which side is not heard. The microphone comes first: refused, the other side is not heard either.
    fn follow(&mut self, call: &[Place], trouble: &mut BTreeSet<String>) -> State {
        self.devices.retain(|device| call.iter().any(|place| place.endpoint == device.endpoint));
        for Place { side, endpoint, is_in_use, .. } in call {
            let now = sound::now();
            let at = self.devices.iter().position(|device| device.endpoint == *endpoint).unwrap_or_else(|| {
                self.devices.push(Device {
                    endpoint: endpoint.clone(),
                    hearing: Hearing::new(*side, now),
                    source: None,
                });
                self.devices.len() - 1
            });
            let device = &mut self.devices[at];
            // Once the app is done with it, it owes nothing.
            if !is_in_use {
                device.hearing = Hearing::new(*side, now);
            }
            if device.hearing.is_lost(now) {
                device.source = None;
            }
            if device.source.is_some() {
                continue;
            }
            match Source::open(*side, endpoint) {
                Ok(source) => {
                    device.source = Some(source);
                    device.hearing.open(sound::now());
                }
                Err(error) => {
                    report(trouble, &error);
                    if *side == Side::Microphone && error.code() == E_ACCESSDENIED {
                        return State::NotAllowed;
                    }
                }
            }
        }
        state_of(self.devices.iter().map(|device| &device.hearing))
    }

    fn read(&mut self, trouble: &mut BTreeSet<String>) -> opus::Result<Vec<Vec<u8>>> {
        let Self { track, devices } = self;
        for Device { endpoint, hearing, source } in devices {
            let Some(open) = source else { continue };
            let read = open.read(|samples, at| {
                track.add(endpoint, samples, at);
                hearing.hear(samples, sound::now());
            });
            // Unplugged or reconfigured: the next look opens it again.
            if let Err(error) = read {
                report(trouble, &error);
                *source = None;
            }
        }
        track.take(sound::now())
    }
}

fn report(trouble: &mut BTreeSet<String>, error: &impl std::fmt::Display) {
    let error = error.to_string();
    if !trouble.contains(&error) {
        eprintln!("life-listen: {error}");
        trouble.insert(error);
    }
}

fn write(frames: &[Vec<u8>]) {
    let mut out = std::io::stdout().lock();
    if frames.iter().try_for_each(|frame| out.write_all(frame)).and_then(|()| out.flush()).is_err() {
        // Life gone: nobody left to hear for.
        exit(0);
    }
}
