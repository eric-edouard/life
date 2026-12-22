//! One display's pictures: Windows.Graphics.Capture hands them over on the graphics card, where they are fitted and made
//! NV12, what encoders take. Nothing of them comes back to memory for a hardware encoder.

use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{E_FAIL, HMODULE};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::core::{Error, Interface, Result, factory};

/// The graphics card, else Windows' own renderer (a virtual machine). shortcut: the first card only, so an encoder on a
/// second one is not used; choose the adapter by its encoder when a real PC needs it.
pub fn device() -> Result<ID3D11Device> {
    let device = made(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| made(D3D_DRIVER_TYPE_WARP))?;
    // The capture's and the encoder's threads use it too.
    _ = unsafe { device.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true) };
    Ok(device)
}

fn made(kind: D3D_DRIVER_TYPE) -> Result<ID3D11Device> {
    let mut device = None;
    let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
    unsafe {
        D3D11CreateDevice(
            None,
            kind,
            HMODULE::default(),
            flags,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
    }
    device.ok_or_else(|| E_FAIL.into())
}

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
}

impl Drop for Capture {
    fn drop(&mut self) {
        _ = self.session.Close();
        _ = self.pool.Close();
        _ = &self.item;
    }
}

fn texture(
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

/// Scales and turns a display's pixels into NV12 in BT.709's video range, on the card's video processor.
struct Fitter {
    video: ID3D11VideoDevice,
    context: ID3D11VideoContext,
    kinds: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    to: (u32, u32),
}

impl Fitter {
    fn new(device: &ID3D11Device, from: (u32, u32), to: (u32, u32)) -> Result<Self> {
        let rate = DXGI_RATIONAL { Numerator: 30, Denominator: 1 };
        let description = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate,
            InputWidth: from.0,
            InputHeight: from.1,
            OutputFrameRate: rate,
            OutputWidth: to.0,
            OutputHeight: to.1,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        unsafe {
            let video: ID3D11VideoDevice = device.cast()?;
            let context: ID3D11VideoContext = device.GetImmediateContext()?.cast()?;
            let kinds = video.CreateVideoProcessorEnumerator(&description)?;
            let processor = video.CreateVideoProcessor(&kinds, 0)?;
            // Full-range RGB in; BT.709 (bit 2) in 16...235 (bits 4 and 5 = 1) out.
            context.VideoProcessorSetStreamColorSpace(
                &processor,
                0,
                &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0 },
            );
            context.VideoProcessorSetOutputColorSpace(
                &processor,
                &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 1 << 2 | 1 << 4 },
            );
            // The card's own "improvements" would smear text.
            context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            Ok(Self { video, context, kinds, processor, to })
        }
    }

    fn fit(&self, device: &ID3D11Device, from: &ID3D11Texture2D) -> Result<ID3D11Texture2D> {
        let to = texture(device, self.to.0, self.to.1, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET)?;
        let (mut input, mut output) = (None, None);
        let input_view = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
            ..Default::default()
        };
        let output_view = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
            ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
            ..Default::default()
        };
        unsafe {
            self.video.CreateVideoProcessorInputView(from, &self.kinds, &input_view, Some(&mut input))?;
            self.video.CreateVideoProcessorOutputView(&to, &self.kinds, &output_view, Some(&mut output))?;
            let output = output.ok_or_else(|| Error::from(E_FAIL))?;
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: std::mem::ManuallyDrop::new(input),
                ..Default::default()
            };
            let done = self.context.VideoProcessorBlt(&self.processor, &output, 0, std::slice::from_ref(&stream));
            std::mem::ManuallyDrop::drop(&mut stream.pInputSurface);
            done?;
        }
        Ok(to)
    }
}
