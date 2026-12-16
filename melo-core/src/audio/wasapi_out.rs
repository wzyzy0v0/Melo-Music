//! Native Windows WASAPI Shared & Exclusive Output Backend (`windows-rs 0.58`)
//! - Exclusive mode negotiates integer PCM (32-bit, 24-in-32, 16-bit) first via IsFormatSupported,
//!   falling back cleanly to Shared mode if hardware rejects Exclusive.
//! - Shared mode respects MixFormat `nChannels` (including 5.1/7.1) by mapping stereo to Front L/R.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleFormat {
    Float32,
    PcmInt32,
    PcmInt24In32,
    PcmInt16,
}

impl SampleFormat {
    pub fn bits(self) -> u16 {
        match self {
            Self::PcmInt16 => 16,
            Self::PcmInt24In32 => 24,
            Self::PcmInt32 | Self::Float32 => 32,
        }
    }
    pub fn label(self, exclusive: bool) -> &'static str {
        match (exclusive, self) {
            (true, Self::PcmInt32) => "exclusive_pcm32",
            (true, Self::PcmInt24In32) => "exclusive_pcm24",
            (true, Self::PcmInt16) => "exclusive_pcm16",
            (true, Self::Float32) => "exclusive_f32",
            (false, _) => "shared_f32",
        }
    }
}

#[cfg(target_os = "windows")]
pub mod imp {
    use super::SampleFormat;
    use std::ptr;
    use std::time::Duration;
    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::*;

    pub struct WasapiOutput {
        client: IAudioClient,
        render: IAudioRenderClient,
        buffer_frames: u32,
        pub sample_rate: u32,
        pub channels: u16,
        pub exclusive: bool,
        pub format: SampleFormat,
    }

    fn make_pcm_wf(sr: u32, bits: u16) -> WAVEFORMATEX {
        let block = 2 * (bits / 8);
        WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 2,
            nSamplesPerSec: sr,
            wBitsPerSample: bits,
            nBlockAlign: block,
            nAvgBytesPerSec: sr * block as u32,
            cbSize: 0,
        }
    }

    fn make_f32_wf(sr: u32) -> WAVEFORMATEX {
        WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: 2,
            nSamplesPerSec: sr,
            wBitsPerSample: 32,
            nBlockAlign: 8,
            nAvgBytesPerSec: sr * 8,
            cbSize: 0,
        }
    }

    impl WasapiOutput {
        pub fn open(target_sr: u32, target_bits: u16, prefer_exclusive: bool) -> Result<Self, String> {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("IMMDeviceEnumerator failed: {e}"))?;
                let device = enumerator
                    .GetDefaultAudioEndpoint(eRender, eConsole)
                    .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}"))?;

                if prefer_exclusive {
                    // Prefer integer PCM matching source bit-depth (16-bit -> PCM16 first; 24/32-bit -> PCM32 first)
                    let candidates = if target_bits <= 16 {
                        [
                            (make_pcm_wf(target_sr, 16), SampleFormat::PcmInt16),
                            (make_pcm_wf(target_sr, 32), SampleFormat::PcmInt32),
                            (make_f32_wf(target_sr), SampleFormat::Float32),
                        ]
                    } else {
                        [
                            (make_pcm_wf(target_sr, 32), SampleFormat::PcmInt32),
                            (make_pcm_wf(target_sr, 16), SampleFormat::PcmInt16),
                            (make_f32_wf(target_sr), SampleFormat::Float32),
                        ]
                    };
                    const AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_CODE: i32 = 0x88890019_u32 as i32;
                    for (wf, fmt) in candidates {
                        let mut client: IAudioClient = device
                            .Activate(CLSCTX_ALL, None)
                            .map_err(|e| format!("Activate failed: {e}"))?;
                        if client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &wf, None).is_err() {
                            continue;
                        }
                        let mut init_res = client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, 400_000, 0, &wf, None);
                        if let Err(ref e) = init_res {
                            if e.code().0 == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_CODE {
                                if let Ok(aligned_frames) = client.GetBufferSize() {
                                    drop(client);
                                    let aligned_hns = ((10_000_000_u64 * aligned_frames as u64 + target_sr as u64 - 1) / target_sr as u64) as i64;
                                    client = device.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
                                    init_res = client.Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, aligned_hns, 0, &wf, None);
                                }
                            }
                        }
                        if init_res.is_ok() {
                            let buffer_frames = client.GetBufferSize().map_err(|e| e.to_string())?;
                            let render: IAudioRenderClient = client.GetService().map_err(|e| e.to_string())?;
                            client.Start().map_err(|e| e.to_string())?;
                            return Ok(Self {
                                client, render, buffer_frames,
                                sample_rate: target_sr, channels: 2, exclusive: true, format: fmt,
                            });
                        }
                    }
                }

                // Fallback / Default: WASAPI Shared Mode using device MixFormat
                let client: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e| format!("Activate failed: {e}"))?;
                let mix_ptr = client.GetMixFormat().map_err(|e| format!("GetMixFormat failed: {e}"))?;
                let mix = *mix_ptr;
                let sr = mix.nSamplesPerSec;
                let channels = mix.nChannels.max(2);

                client
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 400_000, 0, mix_ptr, None)
                    .map_err(|e| format!("Shared Initialize failed: {e}"))?;
                CoTaskMemFree(Some(mix_ptr as *const _));

                let buffer_frames = client.GetBufferSize().map_err(|e| e.to_string())?;
                let render: IAudioRenderClient = client.GetService().map_err(|e| e.to_string())?;
                client.Start().map_err(|e| e.to_string())?;

                Ok(Self {
                    client, render, buffer_frames,
                    sample_rate: sr, channels, exclusive: false, format: SampleFormat::Float32,
                })
            }
        }

        pub fn write_stereo_frames(&self, stereo_f32: &[f32]) -> Result<(), String> {
            let mut offset = 0usize;
            let total = stereo_f32.len() / 2;
            let out_ch = self.channels as usize;

            while offset < total {
                unsafe {
                    let padding = self.client.GetCurrentPadding().map_err(|e| e.to_string())?;
                    let avail = self.buffer_frames.saturating_sub(padding) as usize;
                    if avail == 0 {
                        std::thread::sleep(Duration::from_millis(4));
                        continue;
                    }
                    let count = avail.min(total - offset);
                    let raw = self.render.GetBuffer(count as u32).map_err(|e| e.to_string())?;

                    match self.format {
                        SampleFormat::Float32 => {
                            let dst = raw as *mut f32;
                            if out_ch == 2 {
                                ptr::copy_nonoverlapping(stereo_f32[offset * 2..].as_ptr(), dst, count * 2);
                            } else {
                                // Map stereo L/R into Front L/R of multi-channel MixFormat, zero-fill rest
                                for f in 0..count {
                                    let base = f * out_ch;
                                    *dst.add(base) = stereo_f32[(offset + f) * 2];
                                    *dst.add(base + 1) = stereo_f32[(offset + f) * 2 + 1];
                                    for c in 2..out_ch { *dst.add(base + c) = 0.0; }
                                }
                            }
                        }
                        SampleFormat::PcmInt32 | SampleFormat::PcmInt24In32 => {
                            let dst = raw as *mut i32;
                            for i in 0..(count * 2) {
                                let s = stereo_f32[offset * 2 + i].clamp(-1.0, 1.0);
                                *dst.add(i) = (s * 2_147_483_647.0) as i32;
                            }
                        }
                        SampleFormat::PcmInt16 => {
                            let dst = raw as *mut i16;
                            for i in 0..(count * 2) {
                                let s = stereo_f32[offset * 2 + i].clamp(-1.0, 1.0);
                                *dst.add(i) = (s * 32767.0) as i16;
                            }
                        }
                    }

                    self.render.ReleaseBuffer(count as u32, 0).map_err(|e| e.to_string())?;
                    offset += count;
                }
            }
            Ok(())
        }
    }

    impl Drop for WasapiOutput {
        fn drop(&mut self) { unsafe { let _ = self.client.Stop(); } }
    }
}

#[cfg(not(target_os = "windows"))]
pub mod imp {
    use super::SampleFormat;
    pub struct WasapiOutput {
        pub sample_rate: u32,
        pub channels: u16,
        pub exclusive: bool,
        pub format: SampleFormat,
    }
    impl WasapiOutput {
        pub fn open(target_sr: u32, target_bits: u16, prefer_exclusive: bool) -> Result<Self, String> {
            Ok(Self { sample_rate: target_sr, channels: 2, exclusive: prefer_exclusive, format: SampleFormat::Float32 })
        }
        pub fn write_stereo_frames(&self, stereo_f32: &[f32]) -> Result<(), String> {
            let ms = ((stereo_f32.len() / 2) as u64 * 1000) / self.sample_rate.max(1) as u64;
            std::thread::sleep(std::time::Duration::from_millis(ms.min(20)));
            Ok(())
        }
    }
}

pub use imp::WasapiOutput;
