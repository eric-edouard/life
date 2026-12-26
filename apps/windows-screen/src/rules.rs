//! What a view says and does, apart from Windows: the same frames, input lines and flow as the Mac's `ScreenRules`
//! (apps/mac/Sources/ScreenRules), whose tests these mirror, and Media Foundation's pictures made the phone's.

use serde::{Deserialize, Serialize};

// MARK: Frames out

/// Why the helper ends the view itself; the host has more reasons of its own (`VIEW_ENDS`).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum End {
    Closed,
    Failed,
    Locked,
    NoDisplay,
    Stopped,
    /// No HEVC encoder on this PC.
    Unsupported,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Display {
    pub id: u32,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screen {
    pub can_control: bool,
    pub display: u32,
    pub displays: Vec<Display>,
    pub height: u32,
    /// Names its keys on the phone (Windows, Alt, Ctrl); a Mac says nothing.
    pub system: &'static str,
    pub width: u32,
}

/// A frame: its length (4 bytes, big endian, of what follows), its kind and its content.
fn frame(kind: u8, parts: &[&[u8]]) -> Vec<u8> {
    let length = 1 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut frame = Vec::with_capacity(4 + length);
    frame.extend((length as u32).to_be_bytes());
    frame.push(kind);
    for part in parts {
        frame.extend_from_slice(part);
    }
    frame
}

fn json(kind: u8, value: &impl Serialize) -> Vec<u8> {
    frame(kind, &[&serde_json::to_vec(value).unwrap_or_default()])
}

pub fn screen_frame(screen: &Screen) -> Vec<u8> {
    json(1, screen)
}

pub fn format_frame(sets: &[Vec<u8>]) -> Vec<u8> {
    json(2, &serde_json::json!({ "sets": sets.iter().map(|s| base64(s)).collect::<Vec<_>>() }))
}

pub fn picture_frame(seq: u32, picture: &Picture) -> Vec<u8> {
    frame(if picture.is_key { 3 } else { 4 }, &[&seq.to_be_bytes(), &picture.data])
}

pub fn end_frame(why: End) -> Vec<u8> {
    json(5, &serde_json::json!({ "why": why }))
}

/// Whether Windows keeps the phone's input from what is in front. A phone that does not know this kind skips it.
pub fn reach_frame(is_out_of_reach: bool) -> Vec<u8> {
    json(6, &serde_json::json!({ "isOutOfReach": is_out_of_reach }))
}

/// `still`'s one answer, when there is a picture: a small JPEG.
pub fn still_frame(jpeg: &[u8]) -> Vec<u8> {
    frame(7, &[jpeg])
}

/// Longest side in pixels for `still`, matching the Mac helper (`Still.longest`).
pub const STILL_LONGEST: u32 = 640;

/// CLI subcommands of `life-screen`.
#[derive(Debug, PartialEq)]
pub enum Command {
    Stream,
    Still,
    Release,
    Lock,
    OcrStatus,
    Words(Vec<String>),
}

/// Parses `std::env::args().skip(1)` into a subcommand.
pub fn parse_command<S: AsRef<str>>(args: &[S]) -> Option<Command> {
    match args.first()?.as_ref() {
        "stream" if args.len() == 1 => Some(Command::Stream),
        "still" if args.len() == 1 => Some(Command::Still),
        "release" if args.len() == 1 => Some(Command::Release),
        "lock" if args.len() == 1 => Some(Command::Lock),
        "ocr-status" if args.len() == 1 => Some(Command::OcrStatus),
        "words" => Some(Command::Words(args[1..].iter().map(|s| s.as_ref().to_string()).collect())),
        _ => None,
    }
}

fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::new();
    for three in bytes.chunks(3) {
        let n = three.iter().fold(0u32, |n, b| n << 8 | u32::from(*b)) << (8 * (3 - three.len()));
        for i in 0..4 {
            text.push(if i <= three.len() { LETTERS[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
        }
    }
    text
}

/// A display's pixels fitted in `longest` on its longer side, both even as video encoders take them.
pub fn fitted_to(width: u32, height: u32, longest: u32) -> (u32, u32) {
    let scale = (f64::from(longest) / f64::from(width.max(height).max(1))).min(1.0);
    let even = |side: u32| ((f64::from(side) * scale) as u32 / 2 * 2).max(2);
    (even(width), even(height))
}

/// A display's pixels fitted in the pictures' longest side, both even as HEVC takes them.
pub fn fitted(width: u32, height: u32) -> (u32, u32) {
    fitted_to(width, height, 1920)
}

// MARK: Pictures

#[derive(Debug, PartialEq)]
pub struct Picture {
    pub is_key: bool,
    /// The parameter sets, on a whole picture.
    pub sets: Vec<Vec<u8>>,
    /// Its parts, each behind its length: what the phone's decoder takes.
    pub data: Vec<u8>,
}

/// The build chooses one.
#[allow(dead_code)]
#[derive(Clone, Copy)]
pub enum Codec {
    Hevc,
    H264,
}

enum Part {
    Set,
    Key,
    Delimiter,
    Other,
}

impl Codec {
    fn part(self, unit: &[u8]) -> Part {
        let first = unit.first().copied().unwrap_or(0);
        match self {
            Codec::Hevc => match first >> 1 & 63 {
                32..=34 => Part::Set,
                16..=21 => Part::Key,
                35 => Part::Delimiter,
                _ => Part::Other,
            },
            Codec::H264 => match first & 31 {
                7 | 8 => Part::Set,
                5 => Part::Key,
                9 => Part::Delimiter,
                _ => Part::Other,
            },
        }
    }

    /// An encoder's byte stream as the phone takes it. `header` is the stream's own parameter sets, for an encoder that
    /// leaves them out of its whole pictures. None when there is no picture in it.
    pub fn picture(self, stream: &[u8], header: &[u8]) -> Option<Picture> {
        let mut picture = Picture { is_key: false, sets: vec![], data: vec![] };
        for unit in units(stream) {
            match self.part(unit) {
                Part::Set => {
                    picture.sets.push(unit.to_vec());
                    continue;
                }
                Part::Delimiter => continue,
                Part::Key => picture.is_key = true,
                Part::Other => {}
            }
            picture.data.extend((unit.len() as u32).to_be_bytes());
            picture.data.extend_from_slice(unit);
        }
        if picture.data.is_empty() {
            return None;
        }
        if !picture.is_key {
            picture.sets.clear();
        } else if picture.sets.is_empty() {
            picture.sets =
                units(header).into_iter().filter(|u| matches!(self.part(u), Part::Set)).map(<[u8]>::to_vec).collect();
        }
        Some(picture)
    }
}

/// The units between a byte stream's start codes (00 00 01, a zero more before some).
fn units(stream: &[u8]) -> Vec<&[u8]> {
    let mut starts = vec![];
    let mut at = 0;
    while at + 3 <= stream.len() {
        if stream[at..at + 3] == [0, 0, 1] {
            starts.push(at);
            at += 3;
        } else {
            at += 1;
        }
    }
    let mut units = vec![];
    for (i, start) in starts.iter().enumerate() {
        let mut end = starts.get(i + 1).copied().unwrap_or(stream.len());
        // A unit never ends in a zero: those belong to the next start code.
        while end > start + 3 && stream[end - 1] == 0 {
            end -= 1;
        }
        if end > start + 3 {
            units.push(&stream[start + 3..end]);
        }
    }
    units
}

// MARK: Flow

/// How much picture may be on its way to the phone: the Mac's `PictureFlow` as it is through a relay, which this PC keeps
/// on a direct link too. Seconds.
pub struct PictureFlow {
    waiting: Vec<(u32, usize, f64)>,
    window: usize,
    was_held_back: bool,
    quickest: Option<f64>,
    shrinks_again_at: f64,
}

impl PictureFlow {
    /// Half a second at 4 Mbit/s, the most a view takes; and the least that still moves.
    const MOST: usize = 250_000;
    const LEAST: usize = 12_000;
    const LONGEST_QUEUE: f64 = 0.3;

    pub fn new() -> Self {
        Self { waiting: vec![], window: Self::MOST / 2, was_held_back: false, quickest: None, shrinks_again_at: 0.0 }
    }

    pub fn bits_per_second(&self) -> u32 {
        self.window as u32 * 2 * 8
    }

    pub fn has_room(&mut self) -> bool {
        let has_room = self.waiting.iter().map(|w| w.1).sum::<usize>() < self.window;
        self.was_held_back |= !has_room;
        has_room
    }

    pub fn sent(&mut self, seq: u32, bytes: usize, now: f64) {
        self.waiting.push((seq, bytes, now));
    }

    /// The phone took every picture up to `seq`.
    pub fn acknowledged(&mut self, seq: u32, now: f64) {
        let Some(newest) = self.waiting.iter().rfind(|w| w.0 <= seq).copied() else { return };
        self.waiting.retain(|w| w.0 > seq);
        let age = now - newest.2;
        let least = age.min(self.quickest.unwrap_or(age) + 0.002);
        self.quickest = Some(least);
        let queue = age - least;
        if queue > Self::LONGEST_QUEUE {
            // Once per round: what is already on its way was sent under the old window.
            if now >= self.shrinks_again_at {
                self.window = Self::LEAST.max(self.window * 6 / 10);
                self.shrinks_again_at = now + age;
            }
        } else if queue < Self::LONGEST_QUEUE / 2.0 && self.was_held_back {
            self.window = Self::MOST.min(self.window + self.window / 10);
        }
        self.was_held_back = false;
    }
}

// MARK: Lines in

/// One line of the helper's input: a batch the host already checked, numbered and put in order (`ScreenBatch`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub ack: Option<u32>,
    pub refresh: Option<bool>,
    pub show_display: Option<u32>,
    pub display: Option<u32>,
    #[serde(default)]
    pub inputs: Vec<Input>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Button {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Modifier {
    Command,
    Control,
    Option,
    Shift,
}

/// One thing their hand did, its place in fractions of the display.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Input {
    Move {
        x: f64,
        y: f64,
    },
    #[serde(rename_all = "camelCase")]
    Button {
        x: f64,
        y: f64,
        button: Button,
        is_down: bool,
        clicks: u32,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
    Scroll {
        x: f64,
        y: f64,
        dx: i32,
        dy: i32,
    },
    Text {
        text: String,
    },
    Key {
        key: String,
        #[serde(default)]
        modifiers: Vec<Modifier>,
    },
}

pub type Point = (i32, i32);

/// A display's place on the whole desktop, in pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// What is done to the computer for it.
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    Moved(Point),
    /// Windows gives a click no modifiers of its own: they are keys held from its press to its release.
    Held(Vec<Modifier>, bool),
    Button(Button, bool),
    Scrolled {
        dx: i32,
        dy: i32,
    },
    Typed(String),
    /// Pressed and let go in one act: no key is ever left down.
    Pressed(String, Vec<Modifier>),
}

/// Their hand on the computer: where it is, the buttons it holds and the keys held with each, so all are let go when the
/// view ends.
#[derive(Default)]
pub struct Hand {
    held: Vec<(Button, Vec<Modifier>)>,
    last_press: Point,
}

impl Hand {
    /// `input` on the display at `bounds`. A button already down, or let go twice, does nothing.
    pub fn acts(&mut self, input: &Input, bounds: Bounds) -> Vec<Act> {
        let at = |x: f64, y: f64| {
            // Inside by a hair: the far edge belongs to the next display.
            let along = |part: f64, side: i32| ((part.clamp(0.0, 1.0) * f64::from(side)) as i32).min(side - 1).max(0);
            (bounds.x + along(x, bounds.width), bounds.y + along(y, bounds.height))
        };
        match input {
            Input::Move { x, y } => vec![Act::Moved(at(*x, *y))],
            Input::Button { x, y, button, is_down: true, clicks, modifiers } => {
                if self.held.iter().any(|h| h.0 == *button) {
                    return vec![];
                }
                // Windows counts a double click itself, by how near the presses are: a finger's second tap is not.
                let place = if *clicks > 1 { self.last_press } else { at(*x, *y) };
                self.last_press = place;
                self.held.push((*button, modifiers.clone()));
                let mut acts = vec![Act::Moved(place)];
                if !modifiers.is_empty() {
                    acts.push(Act::Held(modifiers.clone(), true));
                }
                acts.push(Act::Button(*button, true));
                acts
            }
            Input::Button { x, y, button, is_down: false, clicks, .. } => {
                let Some(i) = self.held.iter().position(|h| h.0 == *button) else { return vec![] };
                let place = if *clicks > 1 { self.last_press } else { at(*x, *y) };
                let (_, modifiers) = self.held.remove(i);
                let mut acts = vec![Act::Moved(place)];
                acts.extend(Self::lifted(*button, modifiers));
                acts
            }
            Input::Scroll { x, y, dx, dy } => {
                vec![Act::Moved(at(*x, *y)), Act::Scrolled { dx: *dx, dy: *dy }]
            }
            Input::Text { text } => vec![Act::Typed(text.clone())],
            Input::Key { key, modifiers } => vec![Act::Pressed(key.clone(), modifiers.clone())],
        }
    }

    /// Lets go of everything held.
    pub fn let_go(&mut self) -> Vec<Act> {
        self.held.drain(..).flat_map(|(button, modifiers)| Self::lifted(button, modifiers)).collect()
    }

    fn lifted(button: Button, modifiers: Vec<Modifier>) -> Vec<Act> {
        let mut acts = vec![Act::Button(button, false)];
        if !modifiers.is_empty() {
            acts.push(Act::Held(modifiers, false));
        }
        acts
    }
}

// MARK: Words

/// One line `words` writes, as the Mac's `ScreenWordsLine`: a window's words, or what it does.
#[derive(Serialize)]
#[serde(untagged)]
pub enum WordsLine {
    #[serde(rename_all = "camelCase")]
    Look {
        app: String,
        app_name: String,
        title: String,
        lines: Vec<String>,
    },
    State {
        state: WordsState,
    },
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum WordsState {
    Watching,
    /// Windows has text recognition for none of the owner's languages.
    NoLanguage,
    /// A look took far too long: the app in front froze, or reading was that slow.
    Stuck,
}

/// Whether an app is left out: its program (`chrome.exe`) or its name is one of `left_out`, with or without `.exe`.
pub fn is_left_out(left_out: &[String], app: &str, name: &str) -> bool {
    let (app, name) = (app.to_lowercase(), name.to_lowercase());
    let is_it = |x: String| app == x || app.strip_prefix(&x).is_some_and(|rest| rest.starts_with('.')) || name == x;
    app.is_empty() || left_out.iter().any(|x| is_it(x.to_lowercase()))
}

/// Small-probe dimensions for pre-diffing a window at `1 / side` scale before any full-resolution capture.
pub fn small_probe_size(width: i32, height: i32, side: u32) -> Option<(i32, i32)> {
    let side = i32::try_from(side.max(1)).ok()?;
    let (small_w, small_h) = (width / side, height / side);
    (small_w > 0 && small_h > 0).then_some((small_w, small_h))
}

/// Converts a BGRA buffer already captured at small scale into one luminance byte per pixel.
pub fn grey_small(pixels: &[u8]) -> Vec<u8> {
    pixels
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| ((u32::from(p[0]) * 29 + u32::from(p[1]) * 150 + u32::from(p[2]) * 77) / 256) as u8)
        .collect()
}

/// True when a probe buffer is empty or entirely zero (e.g. hardware-protected surface that desktop DC cannot sample).
pub fn is_uniform_black(grey: &[u8]) -> bool {
    grey.is_empty() || grey.iter().all(|&v| v == 0)
}

/// A picture (4 bytes a pixel, blue first) made small and grey: one value for each `side` by `side` pixels.
pub fn grey(pixels: &[u8], width: usize, side: usize) -> Vec<u8> {
    let columns = width / side;
    let mut small = vec![];
    for rows in pixels.chunks_exact(width * side * 4) {
        let mut sums = vec![0u32; columns];
        for row in rows.chunks_exact(width * 4) {
            for (sum, cell) in sums.iter_mut().zip(row.chunks_exact(side * 4)) {
                let lights = cell.as_chunks::<4>().0.iter();
                *sum +=
                    lights.map(|p| u32::from(p[0]) * 29 + u32::from(p[1]) * 150 + u32::from(p[2]) * 77).sum::<u32>();
            }
        }
        small.extend(sums.iter().map(|sum| (sum / (side * side) as u32 / 256) as u8));
    }
    small
}

/// Whether a window is worth reading: it changed since it was last read, and has settled. The Mac's `SettledWindows`,
/// with its measures.
#[derive(Default)]
pub struct SettledWindows {
    read: std::collections::HashMap<isize, Vec<u8>>,
    last: Option<(isize, Vec<u8>)>,
    moving: u32,
}

impl SettledWindows {
    /// A pixel this much lighter or darker has changed; a window with this many of them has.
    const PIXEL_CHANGE: u8 = 24;
    const CHANGED_PIXELS: usize = 20;
    /// A window that never settles (a film, an animation) is read after this many looks all the same.
    const LONGEST_MOVING: u32 = 5;
    const MOST_WINDOWS: usize = 20;

    /// One look at `window`; true when it is to be read now.
    pub fn is_due(&mut self, window: isize, picture: Vec<u8>) -> bool {
        let before = self.last.replace((window, picture.clone())).filter(|(last, _)| *last == window);
        if self.read.get(&window).is_some_and(|read| !Self::differs(read, &picture)) {
            self.moving = 0;
            return false;
        }
        let is_settled = before.as_ref().is_some_and(|(_, last)| !Self::differs(last, &picture));
        self.moving = if before.is_some() { self.moving + 1 } else { 0 };
        if !is_settled && self.moving < Self::LONGEST_MOVING {
            return false;
        }
        self.moving = 0;
        if self.read.len() >= Self::MOST_WINDOWS {
            self.read.clear();
        }
        self.read.insert(window, picture);
        true
    }

    /// `window` was due but not read: it is due again at the next look.
    pub fn forget(&mut self, window: isize) {
        self.read.remove(&window);
    }

    fn differs(one: &[u8], other: &[u8]) -> bool {
        let changed = || one.iter().zip(other).filter(|(a, b)| a.abs_diff(**b) > Self::PIXEL_CHANGE).count();
        one.len() != other.len() || one.is_empty() || changed() >= Self::CHANGED_PIXELS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BOUNDS: Bounds = Bounds { x: -1920, y: 100, width: 1920, height: 1080 };

    fn input(json: &str) -> Input {
        serde_json::from_str(json).expect("an input")
    }

    #[test]
    fn frames_are_the_macs() {
        assert_eq!(end_frame(End::NoDisplay), [&[0, 0, 0, 21, 5][..], br#"{"why":"no-display"}"#].concat());
        let picture = Picture { is_key: true, sets: vec![], data: vec![9, 8] };
        assert_eq!(picture_frame(258, &picture), [0, 0, 0, 7, 3, 0, 0, 1, 2, 9, 8]);
        assert_eq!(&format_frame(&[vec![1, 2, 3, 4], vec![255]])[5..], br#"{"sets":["AQIDBA==","/w=="]}"#);
        let screen = Screen {
            can_control: true,
            display: 7,
            displays: vec![Display { id: 7, name: "Display 1".into() }],
            height: 1080,
            system: "windows",
            width: 1920,
        };
        assert_eq!(
            &screen_frame(&screen)[5..],
            br#"{"canControl":true,"display":7,"displays":[{"id":7,"name":"Display 1"}],"height":1080,"system":"windows","width":1920}"#
        );
    }

    #[test]
    fn a_display_is_fitted_in_even_sides() {
        assert_eq!(fitted(3840, 2160), (1920, 1080));
        assert_eq!(fitted(1080, 1920), (1080, 1920));
        assert_eq!(fitted(1367, 769), (1366, 768));
        assert_eq!(fitted(0, 0), (2, 2));
        assert_eq!(fitted_to(1920, 1080, STILL_LONGEST), (640, 360));
        assert_eq!(fitted_to(400, 300, STILL_LONGEST), (400, 300));
    }

    #[test]
    fn still_frame_carries_kind_7_and_jpeg_payload() {
        let jpeg = [0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9];
        assert_eq!(still_frame(&jpeg), [0, 0, 0, 7, 7, 0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
        assert_eq!(still_frame(&[]), [0, 0, 0, 1, 7]);
    }

    #[test]
    fn cli_subcommands_are_parsed() {
        assert_eq!(parse_command(&["stream"]), Some(Command::Stream));
        assert_eq!(parse_command(&["still"]), Some(Command::Still));
        assert_eq!(parse_command(&["release"]), Some(Command::Release));
        assert_eq!(parse_command(&["lock"]), Some(Command::Lock));
        assert_eq!(parse_command(&["ocr-status"]), Some(Command::OcrStatus));
        assert_eq!(parse_command(&["words", "Bitwarden"]), Some(Command::Words(vec!["Bitwarden".into()])));
        assert_eq!(parse_command(&["words"]), Some(Command::Words(vec![])));
        assert_eq!(parse_command(&["still", "--extra"]), None);
        assert_eq!(parse_command(&["unknown"]), None);
        assert_eq!(parse_command::<&str>(&[]), None);
    }

    #[test]
    fn a_whole_picture_gives_its_sets_and_its_parts_behind_their_lengths() {
        // Delimiter (35), VPS (32), SPS (33), PPS (34), IDR (19); one start code of 4 bytes, the rest of 3.
        let stream =
            [0, 0, 0, 1, 70, 1, 80, 0, 0, 1, 64, 1, 1, 0, 0, 1, 66, 1, 2, 0, 0, 1, 68, 1, 3, 0, 0, 0, 1, 38, 1, 4, 5];
        let picture = Codec::Hevc.picture(&stream, &[]).expect("a picture");
        assert!(picture.is_key);
        assert_eq!(picture.sets, [vec![64, 1, 1], vec![66, 1, 2], vec![68, 1, 3]]);
        assert_eq!(picture.data, [0, 0, 0, 4, 38, 1, 4, 5]);
    }

    #[test]
    fn a_whole_picture_without_sets_takes_the_streams_own() {
        let header = [0, 0, 0, 1, 64, 1, 1, 0, 0, 1, 66, 1, 2, 0, 0, 1, 68, 1, 3];
        let picture = Codec::Hevc.picture(&[0, 0, 1, 38, 1, 4], &header).expect("a picture");
        assert_eq!(picture.sets.len(), 3);
        let change = Codec::Hevc.picture(&[0, 0, 1, 2, 1, 4], &header).expect("a picture");
        assert_eq!((change.is_key, change.sets.len()), (false, 0));
        assert_eq!(Codec::Hevc.picture(&[0, 0, 1, 64, 1, 1], &header), None);
        assert_eq!(Codec::Hevc.picture(&[], &header), None);
    }

    #[test]
    fn a_slow_link_drops_pictures_and_never_falls_behind() {
        for megabits in [0.5, 2.0, 8.0, 20.0] {
            let bytes_a_second = megabits * 1e6 / 8.0;
            let mut flow = PictureFlow::new();
            let (mut arrives, mut on_way) = (0.0f64, vec![]);
            let (mut oldest, mut sent) = (0.0f64, 0);
            for tick in 0..900 {
                let now = f64::from(tick) / 30.0;
                on_way.retain(|&(seq, at): &(u32, f64)| {
                    if at <= now {
                        flow.acknowledged(seq, now);
                    }
                    at > now
                });
                if flow.has_room() {
                    let bytes = flow.bits_per_second() as f64 / 8.0 / 30.0;
                    flow.sent(tick, bytes as usize, now);
                    arrives = arrives.max(now) + bytes / bytes_a_second;
                    on_way.push((tick, arrives + 0.12));
                    // After the first seconds, in which it learns the link.
                    if tick > 150 {
                        oldest = oldest.max(arrives - now);
                    }
                    sent += 1;
                }
            }
            assert!(oldest < 1.0, "{megabits} Mbit/s: {oldest} s old");
            assert!(sent > 100, "{megabits} Mbit/s: {sent} pictures");
        }
    }

    #[test]
    fn nothing_is_made_while_the_phone_says_nothing() {
        let mut flow = PictureFlow::new();
        let mut bytes = 0;
        for seq in 1..100 {
            if flow.has_room() {
                flow.sent(seq, 20_000, 0.0);
                bytes += 20_000;
            }
        }
        assert!(bytes <= 145_000, "{bytes}");
    }

    #[test]
    fn a_line_is_read_as_the_host_writes_it() {
        let line: Line = serde_json::from_str(
            r#"{"ack":4,"display":7,"inputs":[{"kind":"button","button":"left","clicks":2,"isDown":true,"modifiers":["control"],"x":0.5,"y":0.5},{"kind":"key","key":"pageUp"},{"kind":"text","text":"né"},{"kind":"scroll","dx":-3,"dy":4,"x":0,"y":1}]}"#,
        )
        .expect("a line");
        assert_eq!((line.ack, line.display, line.inputs.len()), (Some(4), Some(7), 4));
        assert!(serde_json::from_str::<Line>(r#"{"inputs":[{"kind":"format-the-disk"}]}"#).is_err());
        assert!(serde_json::from_str::<Line>(r#"{"showDisplay":3,"refresh":true}"#).is_ok());
    }

    #[test]
    fn a_place_is_on_the_display_it_was_touched_on() {
        let mut hand = Hand::default();
        let mut moved = |x: f64, y: f64| hand.acts(&Input::Move { x, y }, BOUNDS);
        assert_eq!(moved(0.0, 0.0), [Act::Moved((-1920, 100))]);
        assert_eq!(moved(1.0, 1.0), [Act::Moved((-1, 1179))]);
        assert_eq!(moved(0.5, 7.0), [Act::Moved((-960, 1179))]);
    }

    #[test]
    fn a_click_with_a_key_held_lets_go_of_both_once() {
        let mut hand = Hand::default();
        let down = input(
            r#"{"kind":"button","button":"left","clicks":1,"isDown":true,"modifiers":["shift"],"x":0.5,"y":0.5}"#,
        );
        let up = input(r#"{"kind":"button","button":"left","clicks":1,"isDown":false,"x":0.5,"y":0.5}"#);
        let place = Act::Moved((-960, 640));
        let shift = |is_down| Act::Held(vec![Modifier::Shift], is_down);
        assert_eq!(hand.acts(&down, BOUNDS), [place.clone(), shift(true), Act::Button(Button::Left, true)]);
        assert_eq!(hand.acts(&down, BOUNDS), []);
        assert_eq!(hand.acts(&up, BOUNDS), [place, Act::Button(Button::Left, false), shift(false)]);
        assert_eq!(hand.acts(&up, BOUNDS), []);
        assert_eq!(hand.let_go(), []);
    }

    #[test]
    fn an_end_mid_drag_lets_go_of_everything_held() {
        let mut hand = Hand::default();
        for button in ["left", "right"] {
            hand.acts(
                &input(&format!(
                    r#"{{"kind":"button","button":"{button}","clicks":1,"isDown":true,"modifiers":["option"],"x":0,"y":0}}"#
                )),
                BOUNDS,
            );
        }
        let option = Act::Held(vec![Modifier::Option], false);
        assert_eq!(
            hand.let_go(),
            [Act::Button(Button::Left, false), option.clone(), Act::Button(Button::Right, false), option]
        );
        assert_eq!(hand.let_go(), []);
    }

    #[test]
    fn a_double_tap_lands_where_its_first_did() {
        let mut hand = Hand::default();
        let tap = |clicks: u32, x: f64, is_down: bool| Input::Button {
            x,
            y: 0.5,
            button: Button::Left,
            is_down,
            clicks,
            modifiers: vec![],
        };
        hand.acts(&tap(1, 0.5, true), BOUNDS);
        hand.acts(&tap(1, 0.5, false), BOUNDS);
        assert_eq!(hand.acts(&tap(2, 0.52, true), BOUNDS)[0], Act::Moved((-960, 640)));
        assert_eq!(hand.acts(&tap(2, 0.52, false), BOUNDS)[0], Act::Moved((-960, 640)));
    }

    #[test]
    fn words_are_said_as_the_mac_says_them() {
        let say = |line: &WordsLine| serde_json::to_string(line).unwrap();
        let state = |state| say(&WordsLine::State { state });
        assert_eq!(state(WordsState::Watching), r#"{"state":"watching"}"#);
        assert_eq!(state(WordsState::NoLanguage), r#"{"state":"no-language"}"#);
        let look = WordsLine::Look {
            app: "reader.exe".into(),
            app_name: "Reader".into(),
            title: "Quay".into(),
            lines: vec!["Ferry at dawn".into()],
        };
        assert_eq!(say(&look), r#"{"app":"reader.exe","appName":"Reader","title":"Quay","lines":["Ferry at dawn"]}"#);
    }

    #[test]
    fn an_app_is_left_out_by_its_program_or_its_name() {
        let out = ["Bitwarden".to_string(), "Diary App".into(), "life.exe".into()];
        for (app, name) in [
            ("Bitwarden.exe", "x"),
            ("vault.exe", "bitwarden"),
            ("d.exe", "DIARY APP"),
            ("Life.exe", ""),
            ("", "Reader"),
        ] {
            assert!(is_left_out(&out, app, name), "{app} {name}");
        }
        assert!(!is_left_out(&out, "bitwardenish.exe", "Reader"));
        assert!(!is_left_out(&out, "lifeboat.exe", "Diary"));
    }

    #[test]
    fn a_picture_is_made_small_and_grey() {
        // Two cells wide with a column over, one cell high with a row over: what is over is dropped.
        let mut pixels = vec![255; 5 * 3 * 4];
        for row in 0..2 {
            pixels[row * 20..row * 20 + 8].fill(0);
        }
        assert_eq!(grey(&pixels, 5, 2), [0, 255]);
        assert_eq!(small_probe_size(1920, 1080, 6), Some((320, 180)));
        assert_eq!(small_probe_size(4, 100, 6), None);
        assert_eq!(grey_small(&[0, 0, 0, 255, 255, 255, 255, 255]), [0, 255]);
        assert!(is_uniform_black(&[]));
        assert!(is_uniform_black(&[0, 0, 0]));
        assert!(!is_uniform_black(&[0, 12, 0]));
    }

    #[test]
    fn a_window_is_read_once_it_changed_and_settled() {
        let (still, other) = (vec![0; 400], vec![255; 400]);
        let mut windows = SettledWindows::default();
        let mut looks = |window, picture: &Vec<u8>| windows.is_due(window, picture.clone());
        assert_eq!([looks(1, &still), looks(1, &still), looks(1, &still)], [false, true, false]);
        // A caret, or a letter: too little to read again.
        let mut caret = still.clone();
        caret[..19].fill(255);
        assert_eq!([looks(1, &caret), looks(1, &caret)], [false, false]);
        assert_eq!([looks(1, &other), looks(1, &other)], [false, true]);
        // Another window starts over, and the first is still known.
        assert_eq!(
            [looks(2, &still), looks(1, &other), looks(2, &still), looks(2, &still)],
            [false, false, false, true]
        );
    }

    #[test]
    fn a_window_that_never_settles_is_read_all_the_same() {
        let mut windows = SettledWindows::default();
        let due: Vec<bool> = (0..7).map(|i| windows.is_due(1, vec![if i % 2 == 0 { 0 } else { 255 }; 400])).collect();
        assert_eq!(due, [false, false, false, false, false, true, false]);
    }
}
