//! Windows' own text recognition (`Windows.Media.Ocr`): the words of a picture in memory, read on this PC.
//!
//! Microsoft's page gives it to apps with package identity alone, which Life's installer lacks. It works without, as
//! Microsoft's own PowerToys relies on; the test below shows it in this helper, so a Windows that stops is seen there.

use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::core::Result;

/// A window as it was, top row first, 4 bytes a pixel (blue, green, red, opaque).
pub struct Picture {
    pub pixels: Vec<u8>,
    pub width: i32,
    pub height: i32,
}

/// The recognition of the first of the owner's Windows languages that has one; None when none is installed.
pub fn reader() -> Result<Option<OcrEngine>> {
    match OcrEngine::TryCreateFromUserProfileLanguages() {
        Ok(engine) => Ok(Some(engine)),
        // Null is how Windows says it: an error without a failure.
        Err(none) if none.code().is_ok() => Ok(None),
        Err(error) => Err(error),
    }
}

/// JSON readiness report for `life-screen ocr-status`: `{"ok":true}` or `{"ok":false,"language":"..."}`.
pub fn ocr_status_json() -> String {
    match reader() {
        Ok(Some(_)) => r#"{"ok":true}"#.to_string(),
        Ok(None) => {
            let lang = windows::Globalization::Language::CurrentInputMethodLanguageTag()
                .ok()
                .map(|tag| tag.to_string_lossy())
                .filter(|s| !s.is_empty());
            serde_json::json!({ "ok": false, "language": lang }).to_string()
        }
        Err(_) => r#"{"ok":false}"#.to_string(),
    }
}

/// The lines of `picture`, top to bottom.
pub fn words_in(engine: &OcrEngine, picture: &Picture) -> Result<Vec<String>> {
    let writer = DataWriter::new()?;
    writer.WriteBytes(&picture.pixels)?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer()?,
        BitmapPixelFormat::Bgra8,
        picture.width,
        picture.height,
    )?;
    let read = engine.RecognizeAsync(&bitmap)?.join()?;
    read.Lines()?.into_iter().map(|line| Ok(line.Text()?.to_string_lossy())).collect()
}

#[cfg(test)]
mod tests {
    use std::ffi::c_void;

    use windows::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, COLORREF};
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    use windows::core::w;

    use super::*;

    const WIDTH: i32 = 900;
    const HEIGHT: i32 = 260;

    /// A made-up window's text, drawn in memory as an app draws it.
    fn picture(lines: &[&str]) -> Picture {
        unsafe {
            let context = CreateCompatibleDC(None);
            let mut info = BITMAPINFO::default();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = WIDTH;
            // Negative: its first row is the top one.
            info.bmiHeader.biHeight = -HEIGHT;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            let mut bits: *mut c_void = std::ptr::null_mut();
            let bitmap = CreateDIBSection(Some(context), &info, DIB_RGB_COLORS, &mut bits, None, 0).unwrap();
            SelectObject(context, bitmap.into());
            let pixels = std::slice::from_raw_parts_mut(bits.cast::<u8>(), (WIDTH * HEIGHT * 4) as usize);
            pixels.fill(255);
            let font = CreateFontW(
                -18,
                0,
                0,
                0,
                400,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                CLEARTYPE_QUALITY,
                0,
                w!("Segoe UI"),
            );
            SelectObject(context, font.into());
            SetTextColor(context, COLORREF(0));
            for (row, line) in lines.iter().enumerate() {
                let text: Vec<u16> = line.encode_utf16().collect();
                assert!(TextOutW(context, 20, 20 + row as i32 * 40, &text).as_bool());
            }
            _ = GdiFlush();
            // Drawn text leaves its pixels see-through.
            pixels.as_chunks_mut::<4>().0.iter_mut().for_each(|pixel| pixel[3] = 255);
            let made = Picture { pixels: pixels.to_vec(), width: WIDTH, height: HEIGHT };
            _ = DeleteDC(context);
            _ = DeleteObject(font.into());
            _ = DeleteObject(bitmap.into());
            made
        }
    }

    #[test]
    fn a_picture_is_read_without_package_identity() {
        let mut length = 0;
        assert_eq!(unsafe { GetCurrentPackageFullName(&mut length, None) }, APPMODEL_ERROR_NO_PACKAGE);
        let languages: Vec<String> = OcrEngine::AvailableRecognizerLanguages()
            .unwrap()
            .into_iter()
            .map(|language| language.LanguageTag().unwrap().to_string_lossy())
            .collect();
        eprintln!("languages: {languages:?}, largest side: {:?}", OcrEngine::MaxImageDimension());
        let engine = reader().unwrap().expect("no recognition language on this PC");
        eprintln!("reads with: {:?}", engine.RecognizerLanguage().unwrap().LanguageTag().unwrap());
        let drawn =
            ["Invoice 4021 for the blue bicycle", "Meeting with Sample Person at 15:30", "Déjà vu à la crémerie"];
        let read = words_in(&engine, &picture(&drawn)).unwrap();
        eprintln!("read: {read:?}");
        assert_eq!(read.len(), 3);
        assert_eq!(read[..2], drawn[..2]);
    }

    /// Run by hand on a PC whose recognition languages were taken out.
    #[test]
    #[ignore = "needs a PC without a recognition language"]
    fn a_pc_without_a_recognition_language_has_no_reader() {
        eprintln!("Windows answers: {:?}", OcrEngine::TryCreateFromUserProfileLanguages().map(|_| "an engine"));
        assert!(reader().unwrap().is_none());
    }
}
