//! Windows' sound: who uses it, and the two ends of a call. Listing who uses the microphone never opens it.

use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AudioSessionStateActive, DEVICE_STATE_ACTIVE, EDataFlow, IAudioCaptureClient, IAudioClient,
    IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX,
    eCapture, eRender,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, CoTaskMemFree};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::core::{Error, HSTRING, Interface, Result};

use crate::rules::{SAMPLE_RATE, Session, Side, began_at};

/// Seconds of the clock Windows stamps sound with. It goes on through sleep.
pub fn now() -> f64 {
    let (mut count, mut a_second) = (0, 1);
    unsafe {
        _ = QueryPerformanceCounter(&mut count);
        _ = QueryPerformanceFrequency(&mut a_second);
    }
    count as f64 / a_second as f64
}

/// Every process with sound running on a microphone or speakers now. A device that can't be asked, unplugged since it was
/// listed say, leaves the others; `failed` hears why.
pub fn sessions(mut failed: impl FnMut(Error)) -> Vec<Session> {
    let mut found = vec![];
    for (flow, side) in [(eCapture, Side::Microphone), (eRender, Side::Speakers)] {
        match endpoints(flow) {
            Ok(endpoints) => {
                for device in endpoints {
                    if let Err(error) = sessions_on(&device, side, &mut found) {
                        failed(error);
                    }
                }
            }
            Err(error) => failed(error),
        }
    }
    found
}

fn endpoints(flow: EDataFlow) -> Result<Vec<IMMDevice>> {
    unsafe {
        let list = devices()?.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)?;
        (0..list.GetCount()?).map(|index| list.Item(index)).collect()
    }
}

/// A manager of its own each time: one kept does not learn of the sessions opened after it.
fn sessions_on(device: &IMMDevice, side: Side, found: &mut Vec<Session>) -> Result<()> {
    unsafe {
        let name = device.GetId()?;
        let endpoint = name.to_string();
        CoTaskMemFree(Some(name.0.cast()));
        let endpoint = endpoint.unwrap_or_default();
        let list = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?.GetSessionEnumerator()?;
        for index in 0..list.GetCount()? {
            // One that ended meanwhile is no use of anything.
            let process = list.GetSession(index).and_then(|session| {
                if session.GetState()? != AudioSessionStateActive {
                    return Ok(None);
                }
                session.cast::<IAudioSessionControl2>()?.GetProcessId().map(Some)
            });
            if let Ok(Some(process)) = process {
                found.push(Session { process, side, endpoint: endpoint.clone() });
            }
        }
        Ok(())
    }
}

fn devices() -> Result<IMMDeviceEnumerator> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

/// How much sound Windows keeps for a listener that is late, in its 100 ns units: 2 s.
const HELD: i64 = 20_000_000;
/// `WAVE_FORMAT_IEEE_FLOAT`.
const FLOAT: u16 = 3;

/// One side being heard: a microphone, or what speakers play (loopback).
pub struct Source {
    pub side: Side,
    pub endpoint: String,
    client: IAudioClient,
    buffers: IAudioCaptureClient,
}

impl Source {
    /// Opened by its id, so Windows never takes it for a call of its own and turns the other sound down.
    pub fn open(side: Side, endpoint: &str) -> Result<Self> {
        let mono = WAVEFORMATEX {
            wFormatTag: FLOAT,
            nChannels: 1,
            nSamplesPerSec: SAMPLE_RATE as u32,
            nAvgBytesPerSec: SAMPLE_RATE as u32 * 4,
            nBlockAlign: 4,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let converted = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let flags = match side {
            Side::Microphone => converted,
            Side::Speakers => converted | AUDCLNT_STREAMFLAGS_LOOPBACK,
        };
        unsafe {
            let device = devices()?.GetDevice(&HSTRING::from(endpoint))?;
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, HELD, 0, &mono, None)?;
            let buffers = client.GetService()?;
            client.Start()?;
            Ok(Self { side, endpoint: endpoint.into(), client, buffers })
        }
    }

    /// Hands over everything heard since the last read, each buffer with when it began; whether there was any.
    pub fn read(&self, mut heard: impl FnMut(&[f32], f64)) -> Result<bool> {
        let mut is_any = false;
        unsafe {
            while self.buffers.GetNextPacketSize()? > 0 {
                let (mut data, mut count, mut flags, mut stamp) = (std::ptr::null_mut(), 0, 0, 0);
                self.buffers.GetBuffer(&mut data, &mut count, &mut flags, None, Some(&mut stamp))?;
                let is = |flag: i32| flags & flag as u32 != 0;
                let samples = if is(AUDCLNT_BUFFERFLAGS_SILENT.0) || data.is_null() {
                    vec![0.0; count as usize]
                } else {
                    std::slice::from_raw_parts(data.cast::<f32>(), count as usize).to_vec()
                };
                self.buffers.ReleaseBuffer(count)?;
                // The performance counter in 100 ns units: the clock `now` reads.
                let stamp = (!is(AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0)).then_some(stamp as f64 / 1e7);
                heard(&samples, began_at(stamp, samples.len(), now()));
                is_any = true;
            }
        }
        Ok(is_any)
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        _ = unsafe { self.client.Stop() };
    }
}
