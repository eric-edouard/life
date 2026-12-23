//! The fitter's stand-in on a hosted runner: Windows' own renderer has no video processor, so this turns the pixels in
//! memory, by the same numbers. Never in the package.

use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_SAMPLE_DESC};
use windows::core::{Error, Result};

pub struct Fitter {
    from: (u32, u32),
    pub to: (u32, u32),
}

impl Fitter {
    pub fn new(_: &ID3D11Device, from: (u32, u32), to: (u32, u32)) -> Result<Self> {
        Ok(Self { from, to })
    }

    pub fn fit(&self, device: &ID3D11Device, from: &ID3D11Texture2D) -> Result<ID3D11Texture2D> {
        let (width, height) = (self.to.0 as usize, self.to.1 as usize);
        let mut nv12 = vec![0u8; width * height * 3 / 2];
        unsafe {
            let context = device.GetImmediateContext()?;
            let mut description = D3D11_TEXTURE2D_DESC::default();
            from.GetDesc(&mut description);
            description.Usage = D3D11_USAGE_STAGING;
            description.BindFlags = 0;
            description.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut copy = None;
            device.CreateTexture2D(&description, None, Some(&mut copy))?;
            let copy = copy.ok_or_else(|| Error::from(E_FAIL))?;
            context.CopyResource(&copy, from);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            context.Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
            let pitch = mapped.RowPitch as usize;
            let pixels = std::slice::from_raw_parts(mapped.pData.cast::<u8>(), pitch * self.from.1 as usize);
            for y in 0..height {
                for x in 0..width {
                    let row = y * self.from.1 as usize / height;
                    let at = row * pitch + x * self.from.0 as usize / width * 4;
                    let [b, g, r] = [pixels[at], pixels[at + 1], pixels[at + 2]].map(|v| f32::from(v) / 255.0);
                    let light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    nv12[y * width + x] = (16.0 + 219.0 * light).round() as u8;
                    if x % 2 == 0 && y % 2 == 0 {
                        let to = width * height + y / 2 * width + x;
                        nv12[to] = (128.0 + 224.0 * (b - light) / 1.8556).round() as u8;
                        nv12[to + 1] = (128.0 + 224.0 * (r - light) / 1.5748).round() as u8;
                    }
                }
            }
            context.Unmap(&copy, 0);
            let description = D3D11_TEXTURE2D_DESC {
                Width: self.to.0,
                Height: self.to.1,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_NV12,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                ..Default::default()
            };
            let first =
                D3D11_SUBRESOURCE_DATA { pSysMem: nv12.as_ptr().cast(), SysMemPitch: self.to.0, SysMemSlicePitch: 0 };
            let mut to = None;
            device.CreateTexture2D(&description, Some(&first), Some(&mut to))?;
            to.ok_or_else(|| Error::from(E_FAIL))
        }
    }
}
