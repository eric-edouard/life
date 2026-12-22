//! HEVC from Media Foundation: the graphics card's encoder, else one Windows has in software (its HEVC Video Extensions).
//! None at all is `Ok(None)`, the view's `unsupported`.

use std::collections::VecDeque;
use std::mem::ManuallyDrop;
use std::sync::OnceLock;

use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::LibraryLoader::{LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
use windows::Win32::System::Variant::VARIANT;
use windows::core::{Error, GUID, Interface, PWSTR, Result, w};

use crate::rules::{Codec, Picture};

const FRAMES_A_SECOND: u32 = 30;

/// What an encoder says on its own thread.
#[derive(Clone, Copy)]
pub enum Told {
    WantsPicture,
    HasPicture,
    Gone,
}

pub struct Encoder {
    codec: Codec,
    activate: IMFActivate,
    transform: IMFTransform,
    settings: Option<ICodecAPI>,
    /// A hardware encoder asks for its pictures and says when one is ready; one in software is asked.
    is_asynchronous: bool,
    wanted: u32,
    bits_per_second: u32,
    streams: (u32, u32),
    last_time: i64,
    ready: VecDeque<Picture>,
    // Kept for as long as the encoder uses it.
    _manager: Option<IMFDXGIDeviceManager>,
}

impl Encoder {
    /// The first encoder of this PC that opens at this size.
    pub fn open(
        codec: Codec,
        device: &ID3D11Device,
        size: (u32, u32),
        bits_per_second: u32,
        tell: impl Fn(Told) + Send + Clone + 'static,
    ) -> Result<Option<Self>> {
        if !has_media_foundation() {
            return Ok(None);
        }
        for activate in encoders(codec)? {
            match Self::start(codec, &activate, device, size, bits_per_second) {
                Ok(encoder) => {
                    eprintln!("life-screen: encoder {}", name_of(&activate));
                    if encoder.is_asynchronous {
                        encoder.listen(tell)?;
                    }
                    return Ok(Some(encoder));
                }
                Err(error) => {
                    eprintln!("life-screen: encoder {} did not open: {}", name_of(&activate), error.code());
                    _ = unsafe { activate.ShutdownObject() };
                }
            }
        }
        Ok(None)
    }

    fn start(
        codec: Codec,
        activate: &IMFActivate,
        device: &ID3D11Device,
        (width, height): (u32, u32),
        bits_per_second: u32,
    ) -> Result<Self> {
        unsafe {
            let transform: IMFTransform = activate.ActivateObject()?;
            let attributes = transform.GetAttributes().ok();
            let is_set = |key| attributes.as_ref().is_some_and(|a| a.GetUINT32(key).is_ok_and(|v| v != 0));
            let is_asynchronous = is_set(&MF_TRANSFORM_ASYNC);
            if let (true, Some(attributes)) = (is_asynchronous, &attributes) {
                attributes.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
            }
            let mut manager = None;
            if is_set(&MF_SA_D3D11_AWARE) {
                let mut token = 0;
                MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
                if let Some(manager) = &manager {
                    manager.ResetDevice(device, token)?;
                    transform.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, manager.as_raw() as usize)?;
                }
            }
            let settings: Option<ICodecAPI> = transform.cast().ok();
            let (mut input, mut output) = ([0], [0]);
            // One that does not number its streams has them at 0.
            if transform.GetStreamIDs(&mut input, &mut output).is_err() {
                (input, output) = ([0], [0]);
            }
            let encoder = Self {
                codec,
                activate: activate.clone(),
                settings,
                is_asynchronous,
                wanted: 0,
                bits_per_second,
                streams: (input[0], output[0]),
                last_time: -1,
                ready: VecDeque::new(),
                transform,
                _manager: manager,
            };
            // Before the types: some take these only then. Each is a wish an encoder may refuse.
            encoder.set(&CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR.0 as u32);
            encoder.set(&CODECAPI_AVEncCommonMeanBitRate, bits_per_second);
            encoder.set(&CODECAPI_AVEncMPVDefaultBPictureCount, 0);
            // A whole picture is asked for, never on a clock: it costs ten others.
            encoder.set(&CODECAPI_AVEncMPVGOPSize, 3000);
            encoder.wish(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true));

            let of = |kind: &GUID| -> Result<IMFMediaType> {
                let of = MFCreateMediaType()?;
                of.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                of.SetGUID(&MF_MT_SUBTYPE, kind)?;
                of.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
                of.SetUINT64(&MF_MT_FRAME_RATE, pair(FRAMES_A_SECOND, 1))?;
                of.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
                of.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                of.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
                of.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
                of.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
                Ok(of)
            };
            let made = of(&format(codec))?;
            made.SetUINT32(&MF_MT_AVG_BITRATE, bits_per_second)?;
            made.SetUINT32(
                &MF_MT_VIDEO_PROFILE,
                match codec {
                    Codec::Hevc => eAVEncH265VProfile_Main_420_8.0 as u32,
                    Codec::H264 => eAVEncH264VProfile_Main.0 as u32,
                },
            )?;
            encoder.transform.SetOutputType(encoder.streams.1, &made, 0)?;
            encoder.transform.SetInputType(encoder.streams.0, &of(&MFVideoFormat_NV12)?, 0)?;
            encoder.transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            encoder.transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            Ok(encoder)
        }
    }

    fn listen(&self, tell: impl Fn(Told) + Send + 'static) -> Result<()> {
        let events = Shared(self.transform.cast::<IMFMediaEventGenerator>()?);
        std::thread::spawn(move || {
            let events = events.into_inner();
            // Ends when the encoder is shut down.
            while let Ok(event) = unsafe { events.GetEvent(MF_EVENT_FLAG_NONE) } {
                let kind = unsafe { event.GetType() }.unwrap_or_default();
                if kind == METransformNeedInput.0 as u32 {
                    tell(Told::WantsPicture);
                } else if kind == METransformHaveOutput.0 as u32 {
                    tell(Told::HasPicture);
                } else if kind == MEError.0 as u32 {
                    break;
                }
            }
            tell(Told::Gone);
        });
        Ok(())
    }

    fn set(&self, setting: &GUID, value: u32) -> bool {
        self.wish(setting, &VARIANT::from(value))
    }

    fn wish(&self, setting: &GUID, value: &VARIANT) -> bool {
        self.settings.as_ref().is_some_and(|s| unsafe { s.SetValue(setting, value) }.is_ok())
    }

    pub fn is_ready(&self) -> bool {
        !self.is_asynchronous || self.wanted > 0
    }

    /// Hands over one picture, `at` seconds since the view began.
    pub fn encode(&mut self, picture: &ID3D11Texture2D, is_whole: bool, bits_per_second: u32, at: f64) -> Result<()> {
        if bits_per_second != self.bits_per_second && self.set(&CODECAPI_AVEncCommonMeanBitRate, bits_per_second) {
            self.bits_per_second = bits_per_second;
        }
        if is_whole {
            self.set(&CODECAPI_AVEncVideoForceKeyFrame, 1);
        }
        self.last_time = ((at * 1e7) as i64).max(self.last_time + 1);
        unsafe {
            let buffer = MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, picture, 0, false)?;
            // Made empty: an encoder takes that for no picture at all.
            buffer.SetCurrentLength(buffer.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(self.last_time)?;
            sample.SetSampleDuration(10_000_000 / i64::from(FRAMES_A_SECOND))?;
            self.transform.ProcessInput(self.streams.0, &sample, 0)?;
        }
        if self.is_asynchronous {
            self.wanted = self.wanted.saturating_sub(1);
        } else {
            while self.take_output()? {}
        }
        Ok(())
    }

    pub fn told(&mut self, told: Told) -> Result<()> {
        match told {
            Told::WantsPicture => self.wanted += 1,
            Told::HasPicture => {
                self.take_output()?;
            }
            Told::Gone => return Err(E_FAIL.into()),
        }
        Ok(())
    }

    pub fn next(&mut self) -> Option<Picture> {
        self.ready.pop_front()
    }

    /// Takes one encoded picture; false when it has none.
    fn take_output(&mut self) -> Result<bool> {
        unsafe {
            let info = self.transform.GetOutputStreamInfo(self.streams.1)?;
            let gives_its_own =
                (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0) as u32;
            let sample = if info.dwFlags & gives_its_own == 0 {
                let sample = MFCreateSample()?;
                sample.AddBuffer(&MFCreateMemoryBuffer(info.cbSize.max(1))?)?;
                Some(sample)
            } else {
                None
            };
            let mut output = [MFT_OUTPUT_DATA_BUFFER {
                dwStreamID: self.streams.1,
                pSample: ManuallyDrop::new(sample),
                ..Default::default()
            }];
            let mut status = 0;
            let done = self.transform.ProcessOutput(0, &mut output, &mut status);
            let [mut output] = output;
            let sample = ManuallyDrop::take(&mut output.pSample);
            ManuallyDrop::drop(&mut output.pEvents);
            match done {
                Ok(()) => {}
                Err(error) if error.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(false),
                Err(error) if error.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    let new = self.transform.GetOutputAvailableType(self.streams.1, 0)?;
                    self.transform.SetOutputType(self.streams.1, &new, 0)?;
                    return Ok(true);
                }
                Err(error) => return Err(error),
            }
            let Some(sample) = sample else { return Ok(true) };
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut start, mut length) = (std::ptr::null_mut(), 0);
            buffer.Lock(&mut start, None, Some(&mut length))?;
            let stream = std::slice::from_raw_parts(start, length as usize).to_vec();
            buffer.Unlock()?;
            self.ready.extend(self.codec.picture(&stream, &self.header()));
            Ok(true)
        }
    }

    /// The stream's parameter sets, as its type has them.
    fn header(&self) -> Vec<u8> {
        let read = || unsafe {
            let of = self.transform.GetOutputCurrentType(self.streams.1)?;
            let mut header = vec![0; of.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER)? as usize];
            of.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut header, None)?;
            Ok::<_, Error>(header)
        };
        read().unwrap_or_default()
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        _ = unsafe { self.activate.ShutdownObject() };
    }
}

/// Media Foundation's objects are free-threaded; the crate does not say it for them.
struct Shared<T>(T);
unsafe impl<T> Send for Shared<T> {}

impl<T> Shared<T> {
    fn into_inner(self) -> T {
        self.0
    }
}

fn pair(high: u32, low: u32) -> u64 {
    u64::from(high) << 32 | u64::from(low)
}

fn format(codec: Codec) -> GUID {
    match codec {
        Codec::Hevc => MFVideoFormat_HEVC,
        Codec::H264 => MFVideoFormat_H264,
    }
}

/// Windows N has none until its Media Feature Pack is installed; a server, until its feature is.
fn has_media_foundation() -> bool {
    static HAS: OnceLock<bool> = OnceLock::new();
    *HAS.get_or_init(|| unsafe {
        LoadLibraryExW(w!("mfplat.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).is_ok()
            && MFStartup(MF_VERSION, MFSTARTUP_LITE).is_ok()
    })
}

/// This PC's encoders: the graphics cards' first, then those in software.
fn encoders(codec: Codec) -> Result<Vec<IMFActivate>> {
    let wanted = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: format(codec) };
    let mut all = vec![];
    for kind in [MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT] {
        let (mut list, mut count) = (std::ptr::null_mut(), 0);
        unsafe {
            MFTEnumEx(
                MFT_CATEGORY_VIDEO_ENCODER,
                kind | MFT_ENUM_FLAG_SORTANDFILTER,
                None,
                Some(&wanted),
                &mut list,
                &mut count,
            )?;
            if !list.is_null() {
                all.extend((0..count as usize).filter_map(|i| list.add(i).read()));
                CoTaskMemFree(Some(list.cast()));
            }
        }
    }
    Ok(all)
}

/// Its maker's name for it, for the log.
fn name_of(activate: &IMFActivate) -> String {
    let (mut name, mut length) = (PWSTR::null(), 0);
    unsafe {
        if activate.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut name, &mut length).is_err() {
            return "without a name".into();
        }
        let text = name.to_string().unwrap_or_default();
        CoTaskMemFree(Some(name.0.cast()));
        text
    }
}
