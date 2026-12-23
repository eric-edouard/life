//! One view, from its start to `finish`, which every end goes through: it lets go of what the hand holds, says why, and
//! ends the process. One thread decides; Windows' own (pictures, encoder, sign), stdin's and stdout's only tell it.

use std::fs::File;
use std::io::{BufRead, Write};
use std::os::windows::io::AsHandle;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

use windows::Graphics::Capture::GraphicsCaptureSession;
use windows::Win32::System::Power::{ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
use windows::core::Result;

use crate::capture::{self, Capture};
use crate::encoder::{Encoder, Told};
use crate::rules::{self, Act, Bounds, Codec, Display, End, Hand, Line, Picture, PictureFlow, Screen};
use crate::sign::{Said, Sign};
use crate::{hands, pc};

/// This only ends a view the host lost: past the host's own limits, up to 15 s for the first picture, then 10 s for the
/// phone's first word, each noticed within a second (`START_MS`, `hearEveryMs`).
const LONGEST_SILENCE: f64 = 30.0;
const BEAT: f64 = 1.0;
const BETWEEN_PICTURES: f64 = 1.0 / 30.0;
/// An encoder silent this long for one picture is given the next: some need a second one before the first comes out.
const LONGEST_ENCODING: f64 = 0.1;
/// How long nothing may come out (a display asleep, a graphics driver starting again) before the view gives up.
const LONGEST_TROUBLE: f64 = 5.0;
const BETWEEN_TRIES: f64 = 0.3;

#[cfg(not(feature = "h264-for-tests"))]
const CODEC: Codec = Codec::Hevc;
#[cfg(feature = "h264-for-tests")]
const CODEC: Codec = Codec::H264;

enum Heard {
    Line(Line),
    /// Stdin ended, or stdout takes no more.
    HostGone,
    Sign(Said),
    /// These two carry the turn of the stage they come from: an older one's are dropped.
    Pictured(u32),
    Encoder(u32, Told),
}

/// The display shown, its pictures and their encoder: made again together after any trouble with the graphics.
struct Stage {
    display: u32,
    bounds: Bounds,
    capture: Capture,
    encoder: Encoder,
}

struct View {
    began: Instant,
    tell: Sender<Heard>,
    output: Sender<Vec<u8>>,
    is_written: Receiver<()>,
    sign: Option<Sign>,
    hand: Hand,
    flow: PictureFlow,
    stage: Option<Stage>,
    turn: u32,
    /// The display to show: the phone's choice, else the one in front.
    wanted: Option<u32>,
    seq: u32,
    is_owed: bool,
    wants_whole: bool,
    /// The picture being encoded was to be whole.
    is_whole: bool,
    encoding_since: Option<f64>,
    trouble_since: Option<f64>,
    tries_at: f64,
    encoded_at: f64,
    heard_at: f64,
    beats_at: f64,
    is_out_of_reach: bool,
    /// Windows refused something: a button may still be down.
    was_refused: bool,
}

/// `life-screen stream`.
pub fn run() -> ! {
    let (tell, heard) = channel();
    let (output, frames) = channel::<Vec<u8>>();
    let (written, is_written) = channel();
    listen(tell.clone());
    write(frames, tell.clone(), written);
    let mut view = View {
        began: Instant::now(),
        tell,
        output,
        is_written,
        sign: None,
        hand: Hand::default(),
        flow: PictureFlow::new(),
        stage: None,
        turn: 0,
        wanted: None,
        seq: 0,
        is_owed: false,
        wants_whole: true,
        is_whole: false,
        encoding_since: None,
        trouble_since: None,
        tries_at: 0.0,
        encoded_at: 0.0,
        heard_at: 0.0,
        beats_at: BEAT,
        is_out_of_reach: false,
        was_refused: false,
    };
    let why = view.live(&heard);
    view.finish(why)
}

fn listen(tell: Sender<Heard>) {
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            // A line it can't read is one it does not act on.
            if let Ok(line) = serde_json::from_str(&line) {
                _ = tell.send(Heard::Line(line));
            }
        }
        _ = tell.send(Heard::HostGone);
    });
}

fn write(frames: Receiver<Vec<u8>>, tell: Sender<Heard>, written: Sender<()>) {
    std::thread::spawn(move || {
        // The file itself: Rust's stdout looks for line ends in what it is given.
        let output = std::io::stdout().as_handle().try_clone_to_owned().map(File::from);
        if let Ok(mut output) = output {
            while let Ok(frame) = frames.recv() {
                if output.write_all(&frame).is_err() {
                    break;
                }
            }
        }
        _ = tell.send(Heard::HostGone);
        _ = written.send(());
    });
}

impl View {
    fn now(&self) -> f64 {
        self.began.elapsed().as_secs_f64()
    }

    fn live(&mut self, heard: &Receiver<Heard>) -> End {
        // Never taken for unlocked when it can't be read.
        if pc::is_locked() != Some(false) {
            return End::Locked;
        }
        if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
            return End::Unsupported;
        }
        let tell = self.tell.clone();
        self.sign = Sign::show(move |said| _ = tell.send(Heard::Sign(said)));
        if self.sign.is_none() {
            // Never watched without the PC saying so.
            return End::Failed;
        }
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };
        hands::stir();
        loop {
            if let Err(why) = self.turn() {
                return why;
            }
            let next = self.next_at() - self.now();
            match heard.recv_timeout(Duration::from_secs_f64(next.clamp(0.001, BEAT))) {
                Ok(told) => {
                    if let Err(why) = self.hear(told) {
                        return why;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return End::Failed,
            }
        }
    }

    /// When there is something to do with nothing heard.
    fn next_at(&mut self) -> f64 {
        let mut at = self.beats_at;
        if self.stage.is_none() {
            at = at.min(self.tries_at);
        } else if let (true, Some(since)) = (self.is_owed, self.encoding_since) {
            at = at.min(since + LONGEST_ENCODING);
        } else if self.can_encode() {
            at = at.min(self.encoded_at + BETWEEN_PICTURES);
        }
        at
    }

    /// What is due now.
    fn turn(&mut self) -> std::result::Result<(), End> {
        let now = self.now();
        if now >= self.beats_at {
            self.beats_at = now + BEAT;
            self.beat()?;
        }
        if self.stage.is_none() && now >= self.tries_at {
            self.show()?;
        }
        if self.encoding_since.is_some_and(|s| now - s >= LONGEST_ENCODING) {
            // Given up by the encoder, or still in it: owed again, and whole if it was to be.
            self.encoding_since = None;
            self.is_owed = true;
            self.wants_whole |= self.is_whole;
            self.trouble_since.get_or_insert(now);
        }
        if let Err(error) = self.encode_if_owed() {
            self.stumble("encode", &error);
        }
        if self.trouble_since.is_some_and(|s| now - s > LONGEST_TROUBLE) {
            return Err(if pc::monitors().is_empty() { End::NoDisplay } else { End::Failed });
        }
        Ok(())
    }

    /// Each second: nothing on a locked screen, no view the server forgot, and a picture even when nothing moved.
    fn beat(&mut self) -> std::result::Result<(), End> {
        if pc::is_locked() != Some(false) {
            return Err(End::Locked);
        }
        let now = self.now();
        if now - self.heard_at > LONGEST_SILENCE {
            return Err(End::Closed);
        }
        let is_out_of_reach = pc::is_front_out_of_reach();
        if is_out_of_reach != self.is_out_of_reach && self.stage.is_some() {
            self.is_out_of_reach = is_out_of_reach;
            self.write(rules::reach_frame(is_out_of_reach));
        }
        // From when it was begun: a slow encoder's would miss every second beat from when it was sent.
        if now - self.encoded_at > 0.9 * BEAT {
            self.is_owed = true;
        }
        Ok(())
    }

    // MARK: The display

    /// Trouble with the graphics: what is there is let go of, and made again.
    fn stumble(&mut self, what: &str, error: &windows::core::Error) {
        eprintln!("life-screen: {what}: {}", error.code());
        let now = self.now();
        self.trouble_since.get_or_insert(now);
        self.leave_stage();
        self.tries_at = now + BETWEEN_TRIES;
    }

    fn leave_stage(&mut self) {
        self.perform_all(|hand| hand.let_go());
        self.stage = None;
        self.encoding_since = None;
        self.turn += 1;
        self.tries_at = 0.0;
    }

    fn show(&mut self) -> std::result::Result<(), End> {
        match self.stage() {
            Ok(Some(())) => Ok(()),
            // It had one: the driver is starting again, say.
            Ok(None) if self.seq > 0 => {
                self.stumble("show", &windows::Win32::Foundation::E_FAIL.into());
                Ok(())
            }
            Ok(None) => Err(End::Unsupported),
            Err(error) => {
                self.stumble("show", &error);
                Ok(())
            }
        }
    }

    /// Shows the wanted display; None when this PC has no graphics card or no encoder.
    fn stage(&mut self) -> Result<Option<()>> {
        let monitors = pc::monitors();
        let front = pc::front_display();
        let shown = monitors
            .iter()
            .find(|m| Some(m.display.id) == self.wanted)
            .or_else(|| monitors.iter().find(|m| m.display.id == front))
            .or_else(|| monitors.first())
            .ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::ERROR_NOT_FOUND))?;
        let turn = self.turn;
        let Some(device) = capture::device()? else { return Ok(None) };
        let (pictured, gone, told) = (self.tell.clone(), self.tell.clone(), self.tell.clone());
        let capture = Capture::start(
            &device,
            shown.handle,
            rules::fitted,
            move || _ = pictured.send(Heard::Pictured(turn)),
            move || _ = gone.send(Heard::Sign(Said::DisplaysChanged)),
        )?;
        let size = capture.size();
        let Some(encoder) = Encoder::open(CODEC, &device, size, self.flow.bits_per_second(), move |t| {
            _ = told.send(Heard::Encoder(turn, t));
        })?
        else {
            return Ok(None);
        };
        self.write(rules::screen_frame(&Screen {
            can_control: true,
            display: shown.display.id,
            displays: monitors.iter().map(|m| m.display.clone()).collect::<Vec<Display>>(),
            height: size.1,
            system: "windows",
            width: size.0,
        }));
        self.stage = Some(Stage { display: shown.display.id, bounds: shown.bounds, capture, encoder });
        self.wants_whole = true;
        self.is_owed = true;
        // The phone forgets with each new screen: said again by the next beat.
        self.is_out_of_reach = false;
        Ok(Some(()))
    }

    // MARK: Pictures

    /// A picture is owed and nothing holds it back but its turn. What does (the link, the encoder, the first picture)
    /// tells it when it no longer will.
    fn can_encode(&mut self) -> bool {
        self.is_owed
            && self.encoding_since.is_none()
            && self.stage.as_ref().is_some_and(|s| s.capture.has_picture() && s.encoder.is_ready())
            && self.flow.has_room()
    }

    fn encode_if_owed(&mut self) -> Result<()> {
        let now = self.now();
        if now < self.encoded_at + BETWEEN_PICTURES || !self.can_encode() {
            return Ok(());
        }
        let Some(stage) = &mut self.stage else { return Ok(()) };
        let picture = stage.capture.picture()?;
        stage.encoder.encode(&picture, self.wants_whole, self.flow.bits_per_second(), now)?;
        self.is_owed = false;
        self.is_whole = self.wants_whole;
        self.wants_whole = false;
        self.encoded_at = now;
        self.encoding_since = Some(now);
        self.send_encoded();
        Ok(())
    }

    fn send_encoded(&mut self) {
        while let Some(picture) = self.stage.as_mut().and_then(|s| s.encoder.next()) {
            self.send(&picture);
        }
    }

    fn send(&mut self, picture: &Picture) {
        self.encoding_since = None;
        self.trouble_since = None;
        self.seq += 1;
        if picture.is_key {
            self.write(rules::format_frame(&picture.sets));
        }
        let frame = rules::picture_frame(self.seq, picture);
        self.flow.sent(self.seq, frame.len(), self.now());
        self.write(frame);
    }

    // MARK: What it hears

    fn hear(&mut self, heard: Heard) -> std::result::Result<(), End> {
        let done = match heard {
            Heard::HostGone => return Err(End::Closed),
            Heard::Sign(Said::Stop) => return Err(End::Stopped),
            Heard::Sign(Said::DisplaysChanged) => {
                // Shown again as it is now; what it showed is kept when it is still there.
                self.wanted = self.stage.as_ref().map(|s| s.display).or(self.wanted);
                self.leave_stage();
                Ok(())
            }
            Heard::Line(line) => return self.take(line),
            Heard::Pictured(turn) if turn == self.turn => {
                self.is_owed = true;
                self.stage.as_mut().map_or(Ok(()), |s| s.capture.take())
            }
            Heard::Encoder(turn, told) if turn == self.turn => {
                let done = self.stage.as_mut().map_or(Ok(()), |s| s.encoder.told(told));
                self.send_encoded();
                done
            }
            Heard::Pictured(_) | Heard::Encoder(..) => Ok(()),
        };
        if let Err(error) = done {
            self.stumble("graphics", &error);
        }
        Ok(())
    }

    fn take(&mut self, line: Line) -> std::result::Result<(), End> {
        let now = self.now();
        self.heard_at = now;
        if let Some(ack) = line.ack {
            self.flow.acknowledged(ack, now);
        }
        if line.refresh == Some(true) {
            self.wants_whole = true;
            self.is_owed = true;
        }
        let shown = self.stage.as_ref().map(|s| (s.display, s.bounds));
        if let Some(display) = line.show_display
            && Some(display) != shown.map(|s| s.0)
        {
            self.wanted = Some(display);
            self.leave_stage();
        } else if !line.inputs.is_empty() {
            if pc::is_locked() != Some(false) {
                return Err(End::Locked);
            }
            // Made on a display no longer shown: it would land somewhere they did not touch.
            if let Some((display, bounds)) = shown
                && line.display == Some(display)
            {
                for input in &line.inputs {
                    self.perform_all(|hand| hand.acts(input, bounds));
                }
            }
        }
        Ok(())
    }

    fn perform_all(&mut self, acts: impl FnOnce(&mut Hand) -> Vec<Act>) {
        for act in acts(&mut self.hand) {
            self.was_refused |= !hands::perform(&act);
        }
    }

    // MARK: Its end

    fn write(&self, frame: Vec<u8>) {
        _ = self.output.send(frame);
    }

    fn finish(mut self, why: End) -> ! {
        self.perform_all(|hand| hand.let_go());
        self.write(rules::end_frame(why));
        // The writer leaves once all is written; a reader that takes nothing holds no one here.
        drop(self.output);
        _ = self.is_written.recv_timeout(Duration::from_millis(500));
        if let Some(sign) = &self.sign {
            sign.remove();
        }
        // The host then runs `release`.
        std::process::exit(i32::from(self.was_refused))
    }
}
