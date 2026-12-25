//! `life-screen still`: one small JPEG of the display in use, for Settings > Computer on the phone, then it leaves.
//! Not a view: no sign, no input, no display woken. A locked screen or missing display is reported as an end frame.

use std::fs::File;
use std::io::Write;
use std::os::windows::io::AsHandle;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use windows::Graphics::Capture::GraphicsCaptureSession;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapEncoder, BitmapInterpolationMode, BitmapPixelFormat};
use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};
use windows::Win32::Foundation::E_FAIL;
use windows::core::{Error, Result};

use crate::capture::{self, Capture};
use crate::pc;
use crate::rules::{self, End};

/// Bounded wait for the first frame from Windows.Graphics.Capture (under the host's 8 s `stillMs`).
const FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(5);

enum Event {
    Arrived,
    Gone,
}

/// `life-screen still`: writes one STILL (kind 7) or END (kind 5) frame to stdout and exits 0.
pub fn run() -> ! {
    let frame = take();
    // Raw OS handle: Rust's stdout looks for line ends in what it is given.
    if let Ok(mut output) = std::io::stdout().as_handle().try_clone_to_owned().map(File::from) {
        _ = output.write_all(&frame);
    }
    std::process::exit(0)
}

fn take() -> Vec<u8> {
    // Never taken for unlocked when it can't be read.
    if pc::is_locked() != Some(false) {
        return rules::end_frame(End::Locked);
    }
    if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
        return rules::end_frame(End::Unsupported);
    }
    let monitors = pc::monitors();
    let front = pc::front_display();
    let Some(shown) = monitors.iter().find(|m| m.display.id == front).or_else(|| monitors.first()) else {
        return rules::end_frame(End::NoDisplay);
    };
    let device = match capture::device() {
        Ok(Some(device)) => device,
        Ok(None) => return rules::end_frame(End::Unsupported),
        Err(error) => {
            eprintln!("life-screen still: device: {}", error.code());
            return rules::end_frame(End::Failed);
        }
    };
    let (tx, rx) = channel();
    let (arrived_tx, gone_tx) = (tx.clone(), tx);
    let mut capture = match Capture::start(
        &device,
        shown.handle,
        |w, h| rules::fitted_to(w, h, rules::STILL_LONGEST),
        move || _ = arrived_tx.send(Event::Arrived),
        move || _ = gone_tx.send(Event::Gone),
    ) {
        Ok(capture) => capture,
        Err(error) => {
            eprintln!("life-screen still: capture: {}", error.code());
            return rules::end_frame(End::Failed);
        }
    };

    let deadline = Instant::now() + FIRST_FRAME_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            eprintln!("life-screen still: timed out waiting for frame");
            return rules::end_frame(End::Failed);
        }
        match rx.recv_timeout(remaining) {
            Ok(Event::Arrived) => {
                if let Err(error) = capture.take() {
                    eprintln!("life-screen still: take: {}", error.code());
                    return rules::end_frame(End::Failed);
                }
                if capture.has_picture() {
                    break;
                }
            }
            Ok(Event::Gone) => return rules::end_frame(End::NoDisplay),
            Err(RecvTimeoutError::Timeout) => {
                eprintln!("life-screen still: timed out waiting for frame");
                return rules::end_frame(End::Failed);
            }
            Err(RecvTimeoutError::Disconnected) => return rules::end_frame(End::Failed),
        }
    }

    // Locked while it was taken: what was behind the lock never leaves.
    if pc::is_locked() != Some(false) {
        return rules::end_frame(End::Locked);
    }

    let (target_w, target_h) = capture.size();
    let (width, height, pixels) = match capture.bgra() {
        Ok(frame) => frame,
        Err(error) => {
            eprintln!("life-screen still: readback: {}", error.code());
            return rules::end_frame(End::Failed);
        }
    };
    drop(capture);

    match encode_jpeg(&pixels, width, height, target_w, target_h) {
        Ok(jpeg) => rules::still_frame(&jpeg),
        Err(error) => {
            eprintln!("life-screen still: jpeg: {}", error.code());
            rules::end_frame(End::Failed)
        }
    }
}

/// Encodes a tightly packed BGRA8 buffer to JPEG scaled to `(target_w, target_h)` using WinRT WIC.
fn encode_jpeg(pixels: &[u8], width: u32, height: u32, target_w: u32, target_h: u32) -> Result<Vec<u8>> {
    let stream = InMemoryRandomAccessStream::new()?;
    let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId()?, &stream)?.join()?;
    encoder.SetPixelData(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore, width, height, 96.0, 96.0, pixels)?;
    if target_w != width || target_h != height {
        let transform = encoder.BitmapTransform()?;
        transform.SetScaledWidth(target_w)?;
        transform.SetScaledHeight(target_h)?;
        transform.SetInterpolationMode(BitmapInterpolationMode::Fant)?;
    }
    encoder.FlushAsync()?.join()?;

    let size = u32::try_from(stream.Size()?).map_err(|_| Error::from(E_FAIL))?;
    let input = stream.GetInputStreamAt(0)?;
    let reader = DataReader::CreateDataReader(&input)?;
    reader.LoadAsync(size)?.join()?;
    let mut jpeg = vec![0u8; size as usize];
    reader.ReadBytes(&mut jpeg)?;
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_bgra_pixels_to_jpeg_in_still_frame() {
        let pixels: Vec<u8> = [0x80u8, 0x60, 0x20, 0xff].repeat(4 * 4);
        let jpeg = encode_jpeg(&pixels, 4, 4, 2, 2).expect("jpeg");
        assert!(jpeg.len() > 4, "empty jpeg");
        assert_eq!(&jpeg[..2], &[0xff, 0xd8], "missing JPEG SOI");
        assert_eq!(&jpeg[jpeg.len() - 2..], &[0xff, 0xd9], "missing JPEG EOI");
        let frame = rules::still_frame(&jpeg);
        assert_eq!(u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize, 1 + jpeg.len());
        assert_eq!(frame[4], 7);
        assert_eq!(&frame[5..], jpeg.as_slice());
    }
}
