use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_RATIONAL};
use windows::core::{Error, Interface, Result};

use crate::capture::texture;

/// Scales and turns a display's pixels into NV12 in BT.709's video range, on the card's video processor.
pub struct Fitter {
    video: ID3D11VideoDevice,
    context: ID3D11VideoContext,
    kinds: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    pub to: (u32, u32),
}

impl Fitter {
    pub fn new(device: &ID3D11Device, from: (u32, u32), to: (u32, u32)) -> Result<Self> {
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

    pub fn fit(&self, device: &ID3D11Device, from: &ID3D11Texture2D) -> Result<ID3D11Texture2D> {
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
