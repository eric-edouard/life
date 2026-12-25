//! One display's pictures: Windows.Graphics.Capture hands them over on the graphics card, where they are fitted and made
//! NV12, what encoders take. Nothing of them comes back to memory for a hardware encoder.

use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{E_FAIL, HMODULE};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{DXGI_ERROR_UNSUPPORTED, IDXGIDevice};
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::core::{Error, Interface, Result, factory};

#[cfg(not(feature = "h264-for-tests"))]
use crate::fitter::Fitter;
#[cfg(feature = "h264-for-tests")]
use crate::fitter_for_tests::Fitter;

/// The graphics card; None when there is none, or only Windows' basic driver, which has no video to it. shortcut: the
/// first card only, so an encoder on a second one is not used; choose the adapter by its encoder when a real PC needs it.
pub fn device() -> Result<Option<ID3D11Device>> {
    let mut device = None;
    let made = unsafe {
        D3D11CreateDevice(None, KIND, HMODULE::default(), FLAGS, None, D3D11_SDK_VERSION, Some(&mut device), None, None)
    };
    if made.as_ref().is_err_and(|e| e.code() == DXGI_ERROR_UNSUPPORTED) {
        return Ok(None);
    }
    made?;
    let device = device.ok_or_else(|| Error::from(E_FAIL))?;
    if KIND == D3D_DRIVER_TYPE_HARDWARE && device.cast::<ID3D11VideoDevice>().is_err() {
        return Ok(None);
    }
    // The capture's and the encoder's threads use it too.
    _ = unsafe { device.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true) };
    Ok(Some(device))
}

#[cfg(not(feature = "h264-for-tests"))]
const KIND: D3D_DRIVER_TYPE = D3D_DRIVER_TYPE_HARDWARE;
#[cfg(not(feature = "h264-for-tests"))]
const FLAGS: D3D11_CREATE_DEVICE_FLAG =
    D3D11_CREATE_DEVICE_FLAG(D3D11_CREATE_DEVICE_BGRA_SUPPORT.0 | D3D11_CREATE_DEVICE_VIDEO_SUPPORT.0);
/// Windows' own renderer: what a hosted runner has.
#[cfg(feature = "h264-for-tests")]
const KIND: D3D_DRIVER_TYPE = windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
#[cfg(feature = "h264-for-tests")]
const FLAGS: D3D11_CREATE_DEVICE_FLAG = D3D11_CREATE_DEVICE_BGRA_SUPPORT;

pub struct Capture {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    /// The newest picture, kept for a whole one asked later while nothing moves.
    newest: ID3D11Texture2D,
    has_picture: bool,
    fitter: Fitter,
    item: GraphicsCaptureItem,
}

impl Capture {
    /// `arrived` and `gone` come on Windows' own threads.
    pub fn start(
        device: &ID3D11Device,
        monitor: HMONITOR,
        fitted: impl Fn(u32, u32) -> (u32, u32),
        arrived: impl Fn() + Send + Sync + 'static,
        gone: impl Fn() + Send + Sync + 'static,
    ) -> Result<Self> {
        let item: GraphicsCaptureItem =
            unsafe { factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?.CreateForMonitor(monitor)? };
        let size = item.Size()?;
        let (width, height) = (size.Width.max(1) as u32, size.Height.max(1) as u32);
        let shared: IDirect3DDevice =
            unsafe { CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)?.cast()? };
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            &shared,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            size,
        )?;
        pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
            arrived();
            Ok(())
        }))?;
        item.Closed(&TypedEventHandler::new(move |_, _| {
            gone();
            Ok(())
        }))?;
        // Its border stays: Windows draws it around the display for as long as this runs.
        let session = pool.CreateCaptureSession(&item)?;
        let capture = Self {
            newest: texture(device, width, height, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET)?,
            has_picture: false,
            fitter: Fitter::new(device, (width, height), fitted(width, height))?,
            context: unsafe { device.GetImmediateContext()? },
            device: device.clone(),
            pool,
            session,
            item,
        };
        capture.session.StartCapture()?;
        Ok(capture)
    }

    pub fn size(&self) -> (u32, u32) {
        self.fitter.to
    }

    pub fn has_picture(&self) -> bool {
        self.has_picture
    }

    /// Takes the newest of what arrived; the pool gets its pictures back, or it hands over no more.
    pub fn take(&mut self) -> Result<()> {
        let mut last = None;
        while let Ok(frame) = self.pool.TryGetNextFrame() {
            if let Some(older) = last.replace(frame) {
                older.Close()?;
            }
        }
        let Some(frame) = last else { return Ok(()) };
        let picture: ID3D11Texture2D =
            unsafe { frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()? };
        unsafe { self.context.CopyResource(&self.newest, &picture) };
        self.has_picture = true;
        frame.Close()
    }

    /// The newest picture as an encoder takes it, in a texture of its own: an encoder may still read the one before.
    pub fn picture(&self) -> Result<ID3D11Texture2D> {
        self.fitter.fit(&self.device, &self.newest)
    }

    /// Copies the newest captured BGRA frame to CPU memory as tightly packed rows (`width * height * 4` bytes).
    pub fn bgra(&self) -> Result<(u32, u32, Vec<u8>)> {
        unsafe {
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            self.newest.GetDesc(&mut desc);
            let (width, height) = (desc.Width, desc.Height);
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut copy = None;
            self.device.CreateTexture2D(&desc, None, Some(&mut copy))?;
            let copy = copy.ok_or_else(|| Error::from(E_FAIL))?;
            self.context.CopyResource(&copy, &self.newest);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let row_bytes = width as usize * 4;
            let pitch = mapped.RowPitch as usize;
            if pitch < row_bytes {
                self.context.Unmap(&copy, 0);
                return Err(Error::from(E_FAIL));
            }
            let src = std::slice::from_raw_parts(mapped.pData.cast::<u8>(), pitch * height as usize);
            let mut pixels = vec![0u8; row_bytes * height as usize];
            for (dst, src_row) in pixels.chunks_exact_mut(row_bytes).zip(src.chunks_exact(pitch)) {
                dst.copy_from_slice(&src_row[..row_bytes]);
            }
            self.context.Unmap(&copy, 0);
            Ok((width, height, pixels))
        }
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        _ = self.session.Close();
        _ = self.pool.Close();
        _ = &self.item;
    }
}

pub fn texture(
    device: &ID3D11Device,
    width: u32,
    height: u32,
    format: DXGI_FORMAT,
    bind: D3D11_BIND_FLAG,
) -> Result<ID3D11Texture2D> {
    let description = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: bind.0 as u32,
        ..Default::default()
    };
    let mut texture = None;
    unsafe { device.CreateTexture2D(&description, None, Some(&mut texture))? };
    texture.ok_or_else(|| Error::from(E_FAIL))
}
