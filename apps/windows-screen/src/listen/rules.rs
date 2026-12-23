//! When it is a call, how its two sides become one track, and what is written of it: the rules and frames of the Mac's
//! `ListenRules` (apps/mac/Sources/ListenRules), whose tests these mirror. Nothing here touches a device.

use std::collections::BTreeMap;

use opus::{Application, Bitrate, Channels, Encoder};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    Microphone,
    Speakers,
}

// MARK: Whether it is a call

/// A process with sound running through a microphone or speakers now, as Windows' audio sessions tell it.
#[derive(Clone, Debug, PartialEq)]
pub struct Session {
    pub process: u32,
    pub side: Side,
    pub endpoint: String,
}

/// A device a call goes through: the app's own choice, which need not be Windows' default.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub side: Side,
    pub endpoint: String,
    /// Whether an app on a call used it at the last look, and not only a moment ago.
    pub is_in_use: bool,
    last: f64,
}

/// How long both are used at once before it is a call: an app's own beep passes in less.
const STARTS_AFTER: f64 = 1.0;
/// How long after both were last used the call is taken as over, and speakers it left are still heard.
const LINGERS: f64 = 20.0;

/// An app that uses a microphone and speakers at once is on a call. A film or music uses the speakers alone and dictation
/// the microphone alone, so neither ever counts.
#[derive(Default)]
pub struct CallGate {
    /// Its microphone first, then every speakers it plays on: a browser plays a call and its music from one process, so
    /// which of them is the call can't be told.
    places: Vec<Place>,
    /// Every microphone in use at the last look, the one opened last at the end.
    microphones: Vec<Session>,
    is_call: bool,
    last: f64,
    since: Option<f64>,
}

impl CallGate {
    /// The sessions at `now` (seconds, any steady clock), without `own`, the listener's process, which uses both itself.
    /// Process 0 is Windows' own sounds.
    pub fn see(&mut self, sessions: &[Session], own: u32, now: f64) {
        let uses = |process: u32, side: Side| sessions.iter().any(|s| s.process == process && s.side == side);
        let is_calling = |s: &&Session| {
            s.process != own && s.process != 0 && uses(s.process, Side::Microphone) && uses(s.process, Side::Speakers)
        };
        self.microphones.retain(|m| sessions.contains(m));
        for session in sessions {
            if session.side == Side::Microphone && !self.microphones.contains(session) {
                self.microphones.push(session.clone());
            }
        }
        // The one opened last: a call opens its own, whatever its app held idle before.
        let microphone = self.microphones.iter().rfind(is_calling).map(|m| m.endpoint.clone());
        for place in &mut self.places {
            place.is_in_use = false;
        }
        if let Some(endpoint) = microphone {
            self.places.retain(|p| p.side == Side::Speakers);
            self.places.insert(0, Place { side: Side::Microphone, endpoint, is_in_use: true, last: now });
            self.last = now;
            self.is_call = self.is_call || now - *self.since.get_or_insert(now) >= STARTS_AFTER;
        } else {
            self.since = None;
            self.is_call = self.is_call && now - self.last < LINGERS;
        }
        for played in sessions.iter().filter(is_calling).filter(|s| s.side == Side::Speakers) {
            let endpoint = played.endpoint.clone();
            self.places.retain(|p| p.endpoint != endpoint);
            self.places.push(Place { side: Side::Speakers, endpoint, is_in_use: true, last: now });
        }
        let is_kept = self.is_call || self.since.is_some();
        self.places.retain(|p| is_kept && now - p.last < LINGERS);
    }

    /// Where the call going on is heard; None without one.
    pub fn call(&self) -> Option<&[Place]> {
        self.is_call.then_some(self.places.as_slice())
    }
}

/// How long one turn of the loop may take, in seconds: a headset is slow to open.
const STALLS_FOR: f64 = 10.0;

/// Whether the computer slept, or its clock was set, since the last turn of the loop: what a capture that went on across
/// it keeps would be hours of silence, or placed wrong. It is started again instead.
pub fn has_jumped(before: std::time::SystemTime, after: std::time::SystemTime) -> bool {
    !after.duration_since(before).is_ok_and(|passed| passed.as_secs_f64() < STALLS_FOR)
}

// MARK: Whether each device is heard

/// How long a device may bring nothing before it counts as not heard, in seconds: a microphone brings its silence too, and
/// so do speakers an app is playing through.
const BRINGS_WITHIN: f64 = 3.0;
/// How long a microphone may bring nothing but exact zeros. A room is never that quiet, but a muted or blocked microphone
/// is, and so for a while is one whose noise filter closes between two sentences.
const SOUNDS_WITHIN: f64 = 30.0;

/// When one device of a call was last heard, however often it is opened again.
pub struct Hearing {
    side: Side,
    /// When it last brought anything, silence too, or was opened.
    brought: f64,
    /// When it last brought what counts as heard: from a microphone, more than exact zeros.
    sounded: f64,
    /// None until it was heard, or was not for too long.
    is_heard: Option<bool>,
}

impl Hearing {
    pub fn new(side: Side, now: f64) -> Self {
        Self { side, brought: now, sounded: now, is_heard: None }
    }

    /// It has its own time to bring something; missing before, it is until it does.
    pub fn open(&mut self, now: f64) {
        self.brought = now;
    }

    /// Its app is done with it: it owes nothing, and what was missing is not forgotten.
    pub fn rest(&mut self, now: f64) {
        (self.brought, self.sounded) = (now, now);
    }

    pub fn hear(&mut self, samples: &[f32], now: f64) {
        self.brought = now;
        if self.side == Side::Speakers || samples.iter().any(|s| *s != 0.0) {
            self.sounded = now;
            self.is_heard = Some(true);
        }
    }

    /// Whether it stopped coming, so it is to be opened again. One that brings zeros is open already.
    pub fn is_lost(&mut self, now: f64) -> bool {
        let is_lost = now - self.brought > BRINGS_WITHIN;
        if is_lost || now - self.sounded > SOUNDS_WITHIN {
            self.is_heard = Some(false);
        }
        is_lost
    }
}

/// What is said of a call heard on these devices; None while one of them can still go either way.
pub fn state_of<'a>(devices: impl Iterator<Item = &'a Hearing>) -> Option<State> {
    let mut state = Some(State::Listening);
    for device in devices {
        match (device.is_heard, device.side) {
            (Some(false), Side::Microphone) => return Some(State::NoMicrophone),
            (Some(false), Side::Speakers) => state = Some(State::NoSpeakers),
            (None, _) if state == Some(State::Listening) => state = None,
            _ => {}
        }
    }
    state
}

// MARK: One track

pub const SAMPLE_RATE: usize = 16_000;
/// One 20 ms packet.
const PACKET_SAMPLES: usize = 320;
/// A buffer this close to where its side stopped goes on from there: two clocks never agree to the sample.
const TOLERANCE: i64 = SAMPLE_RATE as i64 / 25;
/// How long a buffer has to arrive before the track goes on without it.
const PATIENCE: f64 = 0.5;
/// How much sound Windows keeps for a listener that is late, in seconds.
pub const HELD: f64 = 2.0;

/// When `count` samples began. Windows stamps each buffer; a stamp it marks wrong (None), or that no buffer still held
/// could have, gives way to the moment they were read.
pub fn began_at(stamp: Option<f64>, count: usize, now: f64) -> f64 {
    stamp
        .filter(|t| (now - STALLS_FOR - HELD..=now + PATIENCE).contains(t))
        .unwrap_or(now - count as f64 / SAMPLE_RATE as f64)
}

/// One device: its samples not given out yet, and where its last buffer ended.
#[derive(Default)]
struct Waiting {
    samples: Vec<f32>,
    end: Option<i64>,
}

impl Waiting {
    fn place(&mut self, samples: &[f32], position: i64, given: i64) {
        let start = self.end.filter(|end| (position - end).abs() <= TOLERANCE).unwrap_or(position);
        let next = given + self.samples.len() as i64;
        if start > next {
            self.samples.resize(self.samples.len() + (start - next) as usize, 0.0);
        }
        // What is there already, or was given out without it, is never heard twice.
        self.samples.extend(samples.iter().skip((next - start).max(0) as usize));
        self.end = Some(self.end.unwrap_or(start).max(start + samples.len() as i64));
    }
}

/// Every device as one mono track, each buffer placed by when it was captured: one that starts late or drops out never
/// shifts another.
struct Mixer {
    start: f64,
    /// Samples given out so far; every device's waiting samples begin here.
    given: i64,
    /// By endpoint.
    waiting: BTreeMap<String, Waiting>,
}

impl Mixer {
    fn new(start: f64) -> Self {
        Self { start, given: 0, waiting: BTreeMap::new() }
    }

    fn add(&mut self, endpoint: &str, samples: &[f32], at: f64) {
        let position = self.position(at);
        self.waiting.entry(endpoint.into()).or_default().place(samples, position, self.given);
    }

    /// The whole packets that were waited for long enough by `now`.
    fn take(&mut self, now: f64) -> Vec<f32> {
        let waited = (self.position(now - PATIENCE) - self.given).max(0) as usize;
        self.give(waited / PACKET_SAMPLES)
    }

    /// Everything left, its last packet filled with silence.
    fn finish(&mut self) -> Vec<f32> {
        let left = self.waiting.values().map(|w| w.samples.len()).max().unwrap_or(0);
        self.give(left.div_ceil(PACKET_SAMPLES))
    }

    fn position(&self, time: f64) -> i64 {
        ((time - self.start) * SAMPLE_RATE as f64).round() as i64
    }

    fn give(&mut self, packets: usize) -> Vec<f32> {
        let count = packets * PACKET_SAMPLES;
        let mut mixed = vec![0.0; count];
        for Waiting { samples, .. } in self.waiting.values_mut() {
            let there = samples.len().min(count);
            for (sum, sample) in mixed.iter_mut().zip(samples.drain(..there)) {
                *sum += sample;
            }
        }
        for sample in &mut mixed {
            *sample = sample.clamp(-1.0, 1.0);
        }
        self.given += count as i64;
        mixed
    }
}

// MARK: Frames out

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    Listening,
    /// The microphone does not come, or only as exact zeros: the owner's side is not heard.
    NoMicrophone,
    /// The computer's own sound does not come: the other side is not heard. The Mac never says it.
    NoSpeakers,
    NotAllowed,
    Waiting,
}

/// A frame: its length (4 bytes, big endian, of what follows), its kind and its content.
fn frame(kind: u8, content: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(5 + content.len());
    frame.extend((content.len() as u32 + 1).to_be_bytes());
    frame.push(kind);
    frame.extend_from_slice(content);
    frame
}

pub fn state_frame(state: State) -> Vec<u8> {
    let word = match state {
        State::Listening => "listening",
        State::NoMicrophone => "no-microphone",
        State::NoSpeakers => "no-speakers",
        State::NotAllowed => "not-allowed",
        State::Waiting => "waiting",
    };
    frame(2, word.as_bytes())
}

/// One capture's packets as pages of a second, each placed from the capture's start by the packets before it.
struct Pages {
    start_ms: u64,
    packets: Vec<Vec<u8>>,
}

impl Pages {
    const FULL: usize = 50;
    const PACKET_MS: u64 = 20;

    /// Adds one packet; the page's frame once it is full.
    fn add(&mut self, packet: Vec<u8>) -> Option<Vec<u8>> {
        self.packets.push(packet);
        (self.packets.len() == Self::FULL).then(|| self.finish()).flatten()
    }

    /// What is left: when it plays (8 bytes, big endian, epoch ms), then its packets, each after its length (2 bytes, big
    /// endian). None when nothing is.
    fn finish(&mut self) -> Option<Vec<u8>> {
        if self.packets.is_empty() {
            return None;
        }
        let mut content = self.start_ms.to_be_bytes().to_vec();
        self.start_ms += self.packets.len() as u64 * Self::PACKET_MS;
        for packet in self.packets.drain(..) {
            content.extend((packet.len() as u16).to_be_bytes());
            content.extend(packet);
        }
        Some(frame(1, &content))
    }
}

/// Clear for two voices at once and what plays behind them: about 11 MB an hour, as on the Mac.
const BIT_RATE: i32 = 24_000;
/// The largest Opus packet of one 20 ms frame (RFC 6716, 3.2.1).
const PACKET_BYTES: usize = 1275;

/// One call's sound, from every device's buffers to the pages Life keeps.
pub struct Track {
    mixer: Mixer,
    encoder: Encoder,
    pages: Pages,
}

impl Track {
    /// A track that begins now: `start` in seconds of the clock the buffers are stamped with, `start_ms` as the epoch's.
    pub fn new(start: f64, start_ms: u64) -> opus::Result<Self> {
        let mut encoder = Encoder::new(SAMPLE_RATE as u32, Channels::Mono, Application::Voip)?;
        encoder.set_bitrate(Bitrate::Bits(BIT_RATE))?;
        Ok(Self { mixer: Mixer::new(start), encoder, pages: Pages { start_ms, packets: vec![] } })
    }

    pub fn add(&mut self, endpoint: &str, samples: &[f32], at: f64) {
        self.mixer.add(endpoint, samples, at);
    }

    /// The pages full by `now`, as frames.
    pub fn take(&mut self, now: f64) -> opus::Result<Vec<Vec<u8>>> {
        let samples = self.mixer.take(now);
        self.encode(&samples)
    }

    /// Everything left: the call is over.
    pub fn finish(&mut self) -> opus::Result<Vec<Vec<u8>>> {
        let samples = self.mixer.finish();
        let mut frames = self.encode(&samples)?;
        frames.extend(self.pages.finish());
        Ok(frames)
    }

    fn encode(&mut self, samples: &[f32]) -> opus::Result<Vec<Vec<u8>>> {
        let mut frames = vec![];
        for packet in samples.as_chunks::<PACKET_SAMPLES>().0 {
            let packet = self.encoder.encode_vec_float(packet, PACKET_BYTES)?;
            frames.extend(self.pages.add(packet));
        }
        Ok(frames)
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, SystemTime};

    use super::*;

    const OWN: u32 = 1;

    fn on(process: u32, side: Side, endpoint: &str) -> Session {
        Session { process, side, endpoint: endpoint.into() }
    }

    fn both(process: u32) -> Vec<Session> {
        vec![on(process, Side::Microphone, "mic"), on(process, Side::Speakers, "speakers")]
    }

    #[test]
    fn a_film_music_dictation_windows_own_sounds_and_the_listener_are_no_call() {
        let mut gate = CallGate::default();
        let mut sessions = vec![on(2, Side::Speakers, "speakers"), on(3, Side::Microphone, "mic")];
        sessions.extend(both(OWN));
        sessions.extend(both(0));
        for second in 0..120 {
            gate.see(&sessions, OWN, f64::from(second));
            assert_eq!(gate.call(), None);
            assert!(gate.places.is_empty());
        }
    }

    #[test]
    fn a_call_starts_once_both_are_held_and_ends_after_its_pause() {
        let mut gate = CallGate::default();
        gate.see(&both(2), OWN, 0.0);
        assert!(gate.call().is_none());
        // A beep: gone before a second.
        gate.see(&[], OWN, 0.5);
        gate.see(&both(2), OWN, 1.0);
        assert!(gate.call().is_none());
        gate.see(&both(2), OWN, 2.0);
        assert!(gate.call().is_some());
        // Muted a moment, then back.
        gate.see(&both(2)[1..], OWN, 15.0);
        assert!(gate.call().unwrap().iter().all(|p| !p.is_in_use));
        gate.see(&both(2), OWN, 16.0);
        // Hung up, a film in the same app: over once the pause has passed.
        gate.see(&both(2)[1..], OWN, 35.0);
        assert!(gate.call().is_some());
        gate.see(&both(2)[1..], OWN, 36.0);
        assert!(gate.call().is_none());
    }

    fn microphone(id: &str) -> Session {
        on(2, Side::Microphone, id)
    }

    fn speakers(id: &str) -> Session {
        on(2, Side::Speakers, id)
    }

    /// Where the call is heard after each look, a second apart: the microphone, then its speakers.
    fn heard_at(looks: &[&[Session]]) -> Vec<Vec<String>> {
        let mut gate = CallGate::default();
        let mut second = 0.0;
        let look = |sessions: &&[Session]| {
            gate.see(sessions, OWN, second);
            second += 1.0;
            gate.call().unwrap_or_default().iter().map(|p| p.endpoint.clone()).collect()
        };
        looks.iter().map(look).collect()
    }

    /// A browser plays every tab from one process: its music is no reason to miss its call.
    #[test]
    fn every_speakers_the_calls_app_plays_on_are_heard_whichever_came_first() {
        let (mic, music, call) = (microphone("headset"), speakers("desk"), speakers("headset out"));
        let other = on(9, Side::Speakers, "television");
        let wrong_first = [other.clone(), mic.clone(), music.clone(), call.clone()];
        assert_eq!(heard_at(&[&wrong_first, &wrong_first])[1], ["headset", "desk", "headset out"]);
        let before = [mic.clone(), music.clone(), other];
        let heard = heard_at(&[&before, &before, &wrong_first]);
        assert_eq!(heard[0], [""; 0]);
        assert_eq!(heard[1], ["headset", "desk"]);
        assert_eq!(heard[2], ["headset", "desk", "headset out"]);
    }

    #[test]
    fn speakers_left_are_heard_a_while_more_and_owe_nothing() {
        let mut gate = CallGate::default();
        let ringing = [microphone("mic"), speakers("ring"), speakers("call")];
        gate.see(&ringing, OWN, 0.0);
        gate.see(&ringing, OWN, 1.0);
        let calling = [microphone("mic"), speakers("call")];
        gate.see(&calling, OWN, 20.0);
        let is_in_use =
            |gate: &CallGate, id: &str| gate.call().unwrap().iter().find(|p| p.endpoint == id).map(|p| p.is_in_use);
        assert_eq!(is_in_use(&gate, "ring"), Some(false));
        assert_eq!(is_in_use(&gate, "call"), Some(true));
        gate.see(&calling, OWN, 21.0);
        assert_eq!(is_in_use(&gate, "ring"), None);
    }

    #[test]
    fn the_microphone_opened_last_is_the_calls_and_one_held_idle_never_sticks() {
        let (idle, own, out) = (microphone("webcam"), microphone("headset"), speakers("speakers"));
        let before = [idle.clone(), out.clone()];
        let calling = [idle.clone(), own.clone(), out.clone()];
        let heard = heard_at(&[&before, &before, &calling, &calling, &before]);
        let microphones: Vec<&str> = heard[1..].iter().map(|places| places[0].as_str()).collect();
        assert_eq!(microphones, ["webcam", "headset", "headset", "webcam"]);
        // A silent moment, Windows listing them the other way round: still the one opened last.
        let listed = [own.clone(), idle.clone(), out.clone()];
        let heard = heard_at(&[&before, &before, &listed, &listed[..2], &listed]);
        assert_eq!(heard[4][0], "headset");
        // Another app's call, over a browser that holds both all along.
        let mut calling = before.to_vec();
        calling.extend([on(3, Side::Microphone, "headset"), on(3, Side::Speakers, "headset out")]);
        let heard = heard_at(&[&before, &before, &calling, &calling]);
        assert_eq!(heard[3], ["headset", "speakers", "headset out"]);
    }

    #[test]
    fn a_microphone_that_brings_only_zeros_is_said_and_heard_again_at_its_first_sound() {
        let mut microphone = Hearing::new(Side::Microphone, 0.0);
        let mut speakers = Hearing::new(Side::Speakers, 0.0);
        let mut second = |now: f64, sample: f32| {
            microphone.hear(&[0.0, sample], now);
            // Speakers with nobody talking are no trouble.
            speakers.hear(&[0.0; 2], now);
            assert!(!microphone.is_lost(now) && !speakers.is_lost(now));
            state_of([&microphone, &speakers].into_iter())
        };
        for now in 1..=30 {
            assert_eq!(second(f64::from(now), 0.0), None);
        }
        assert_eq!(second(31.0, 0.0), Some(State::NoMicrophone));
        assert_eq!(second(32.0, 0.00001), Some(State::Listening));
        assert_eq!(second(62.0, 0.0), Some(State::Listening));
        assert_eq!(second(63.0, 0.0), Some(State::NoMicrophone));
    }

    #[test]
    fn a_device_that_stops_coming_is_opened_again_and_missing_until_it_is_heard() {
        let mut speakers = Hearing::new(Side::Speakers, 0.0);
        assert!(!speakers.is_lost(3.0));
        assert!(speakers.is_lost(3.5));
        speakers.open(3.5);
        // Its own three seconds, and still missing meanwhile.
        assert!(!speakers.is_lost(6.5));
        assert_eq!(state_of([&speakers].into_iter()), Some(State::NoSpeakers));
        speakers.hear(&[0.0], 6.5);
        assert!(!speakers.is_lost(7.0));
        assert_eq!(state_of([&speakers].into_iter()), Some(State::Listening));
        // Opened late in a call: no trouble before its time.
        let mut late = Hearing::new(Side::Speakers, 100.0);
        assert!(!late.is_lost(102.0));
        assert_eq!(state_of([&speakers, &late].into_iter()), None);
    }

    /// `call-sound.ts` keeps a trouble until `listening`, so that is said once both sides were heard and never before.
    #[test]
    fn a_side_missing_at_the_end_of_a_call_is_until_the_next_one_is_heard() {
        let mut speakers = Hearing::new(Side::Speakers, 0.0);
        speakers.hear(&[0.0], 31.0);
        let mut microphone = Hearing::new(Side::Microphone, 0.0);
        microphone.hear(&[0.0], 31.0);
        assert!(!microphone.is_lost(31.0));
        assert_eq!(state_of([&microphone, &speakers].into_iter()), Some(State::NoMicrophone));
        // He hangs up, and it is still open a while.
        microphone.rest(32.0);
        assert!(!microphone.is_lost(33.0));
        assert_eq!(state_of([&microphone, &speakers].into_iter()), Some(State::NoMicrophone));
        // The next call opens it anew.
        let mut microphone = Hearing::new(Side::Microphone, 100.0);
        assert_eq!(state_of([&microphone, &speakers].into_iter()), None);
        microphone.hear(&[0.1], 101.0);
        assert_eq!(state_of([&microphone, &speakers].into_iter()), Some(State::Listening));
    }

    #[test]
    fn a_sleep_or_a_clock_set_starts_the_capture_again() {
        let then = SystemTime::UNIX_EPOCH + Duration::from_secs(1_766_199_600);
        assert!(!has_jumped(then, then + Duration::from_secs(9)));
        assert!(has_jumped(then, then + Duration::from_secs(3600)));
        assert!(has_jumped(then, then - Duration::from_millis(1)));
    }

    #[test]
    fn a_wrong_stamp_gives_way_to_the_moment_it_was_read() {
        // The second after a stall.
        assert_eq!(began_at(Some(89.0), 1600, 100.0), 89.0);
        for wrong in [None, Some(87.0), Some(100.6)] {
            assert_eq!(began_at(wrong, 1600, 100.0), 99.9);
        }
    }

    #[test]
    fn both_sides_are_one_track_placed_by_when_they_were_heard() {
        let mut mixer = Mixer::new(100.0);
        mixer.add("speakers", &[0.25; 640], 100.0);
        assert!(mixer.take(100.04).is_empty());
        // The microphone opens 20 ms later, and its clock is a sample off.
        mixer.add("microphone", &[0.5; 320], 100.02 + 1.0 / 16_000.0);
        // Other speakers its app plays on, for the first half.
        mixer.add("other speakers", &[0.125; 320], 100.0);
        let mixed = mixer.finish();
        assert_eq!(mixed.len(), 960);
        assert!(mixed[..320].iter().all(|s| *s == 0.375));
        assert!(mixed[340..640].iter().all(|s| *s == 0.75));
    }

    #[test]
    fn a_silent_side_never_holds_the_other_and_nothing_is_heard_twice() {
        let mut mixer = Mixer::new(0.0);
        mixer.add("microphone", &[0.5; 16_000], 0.0);
        assert_eq!(mixer.take(1.0).len(), 8000);
        // The same buffer again, and a loud pair: cut to what is new, never past full scale.
        mixer.add("microphone", &[0.5; 16_000], 0.0);
        mixer.add("speakers", &[0.9; 8000], 0.5);
        let rest = mixer.take(1.5);
        assert_eq!(rest.len(), 8000);
        assert!(rest.iter().all(|s| *s == 1.0));
        assert!(mixer.finish().is_empty());
        mixer.add("speakers", &[0.5], 1.0);
        assert_eq!(mixer.finish().len(), 320);
    }

    #[test]
    fn pages_follow_each_other_in_time_as_life_reads_them() {
        let mut pages = Pages { start_ms: 1_766_199_600_140, packets: vec![] };
        let packet = || vec![72, 7];
        let mut full = None;
        for _ in 0..Pages::FULL {
            full = pages.add(packet());
        }
        // The Mac's own bytes: 4 of length, the kind, 8 of time, then 50 packets of 2 bytes after 2 of length each.
        let full = full.unwrap();
        assert_eq!(full.len(), 13 + 200);
        assert_eq!(full[..17], [0, 0, 0, 209, 1, 0, 0, 1, 0x9B, 0x39, 0xB3, 0x24, 0x0C, 0, 2, 72, 7]);
        assert_eq!(pages.finish(), None);
        assert_eq!(pages.add(packet()), None);
        let mut last = 1_766_199_601_140_u64.to_be_bytes().to_vec();
        last.extend([0, 2, 72, 7]);
        assert_eq!(pages.finish(), Some(frame(1, &last)));
        assert_eq!(state_frame(State::NotAllowed), [&[0, 0, 0, 12, 2][..], b"not-allowed"].concat());
    }

    /// Both sides through the real encoder and back: his tone and theirs are both in what Life keeps, in time.
    #[test]
    fn what_is_kept_plays_both_sides_back() {
        let tone = |hertz: f64, from: usize| -> Vec<f32> {
            let angle = |n: usize| (from + n) as f64 / SAMPLE_RATE as f64 * hertz * std::f64::consts::TAU;
            (0..1600).map(|n| (angle(n).sin() * 0.3) as f32).collect()
        };
        let mut track = Track::new(10.0, 5000).unwrap();
        let mut frames = vec![];
        for step in 0..30 {
            let at = 10.0 + step as f64 / 10.0;
            track.add("microphone", &tone(300.0, step * 1600), at);
            // They speak for the second second alone.
            if (10..20).contains(&step) {
                track.add("speakers", &tone(1100.0, step * 1600), at);
            }
            frames.extend(track.take(at + 0.1).unwrap());
        }
        frames.extend(track.finish().unwrap());

        let mut decoder = opus::Decoder::new(SAMPLE_RATE as u32, Channels::Mono).unwrap();
        let mut heard = vec![];
        for (second, frame) in frames.iter().enumerate() {
            assert_eq!(frame[4], 1);
            assert_eq!(frame[5..13], (5000 + second as u64 * 1000).to_be_bytes());
            let mut rest = &frame[13..];
            while let [high, low, after @ ..] = rest {
                let (packet, next) = after.split_at(usize::from(u16::from_be_bytes([*high, *low])));
                // What the voice server takes: one frame, mono.
                assert_eq!(packet[0] % 8, 0);
                let mut samples = [0.0; PACKET_SAMPLES];
                assert_eq!(decoder.decode_float(packet, &mut samples, false).unwrap(), PACKET_SAMPLES);
                heard.extend(samples);
                rest = next;
            }
        }
        assert_eq!(heard.len(), 3 * SAMPLE_RATE);
        let loudness = |hertz: f64, second: usize| {
            let part = &heard[second * SAMPLE_RATE + 3200..(second + 1) * SAMPLE_RATE - 3200];
            let (mut sine, mut cosine) = (0.0, 0.0);
            for (n, sample) in part.iter().enumerate() {
                let angle = n as f64 / SAMPLE_RATE as f64 * hertz * std::f64::consts::TAU;
                sine += angle.sin() * f64::from(*sample);
                cosine += angle.cos() * f64::from(*sample);
            }
            sine.hypot(cosine) / part.len() as f64
        };
        for second in 0..3 {
            assert!(loudness(300.0, second) > 0.05, "his side, second {second}");
        }
        assert!(loudness(1100.0, 1) > 0.05);
        assert!(loudness(1100.0, 0) < 0.01 && loudness(1100.0, 2) < 0.01);
    }
}
