use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineOutputMode {
    Shared,
    Exclusive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PcmOutputFormat {
    F32Shared,
    I16,
    I24Packed,
    I24In32,
    I32,
}

impl PcmOutputFormat {
    pub fn container_bits(self) -> u16 {
        match self {
            Self::I16 => 16,
            Self::I24Packed => 24,
            Self::I24In32 | Self::I32 | Self::F32Shared => 32,
        }
    }

    pub fn valid_bits(self) -> u16 {
        match self {
            Self::I16 => 16,
            Self::I24Packed | Self::I24In32 => 24,
            Self::I32 | Self::F32Shared => 32,
        }
    }

    pub fn bytes_per_sample(self) -> usize {
        (self.container_bits() / 8) as usize
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::F32Shared => "Float 32-bit (共享)",
            Self::I16 => "PCM 16-bit",
            Self::I24Packed => "PCM 24-bit",
            Self::I24In32 => "PCM 24/32-bit",
            Self::I32 => "PCM 32-bit",
        }
    }
}

/// Pack normalized interleaved f32 samples into target WASAPI byte layout.
pub fn pack_pcm_samples(interleaved_f32: &[f32], fmt: PcmOutputFormat, out: &mut Vec<u8>) {
    out.clear();
    out.reserve(interleaved_f32.len() * fmt.bytes_per_sample());
    match fmt {
        PcmOutputFormat::F32Shared => {
            for &raw in interleaved_f32 {
                out.extend_from_slice(&raw.clamp(-1.0, 1.0).to_le_bytes());
            }
        }
        PcmOutputFormat::I16 => {
            for &raw in interleaved_f32 {
                let s = raw.clamp(-1.0, 1.0);
                let v = (s * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
                out.extend_from_slice(&v.to_le_bytes());
            }
        }
        PcmOutputFormat::I24Packed => {
            for &raw in interleaved_f32 {
                let s = raw.clamp(-1.0, 1.0);
                let v = (s * 8_388_607.0).round().clamp(-8_388_608.0, 8_388_607.0) as i32;
                let b = v.to_le_bytes();
                out.extend_from_slice(&b[0..3]);
            }
        }
        PcmOutputFormat::I24In32 => {
            for &raw in interleaved_f32 {
                let s = raw.clamp(-1.0, 1.0);
                let v = (s * 8_388_607.0).round().clamp(-8_388_608.0, 8_388_607.0) as i32;
                out.extend_from_slice(&(v << 8).to_le_bytes());
            }
        }
        PcmOutputFormat::I32 => {
            for &raw in interleaved_f32 {
                let s = raw.clamp(-1.0, 1.0) as f64;
                let v = (s * 2_147_483_647.0)
                    .round()
                    .clamp(-2_147_483_648.0, 2_147_483_647.0) as i32;
                out.extend_from_slice(&v.to_le_bytes());
            }
        }
    }
}

pub struct OutputNegotiated {
    pub actual_mode: EngineOutputMode,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub format: PcmOutputFormat,
    pub buffer_frames: u32,
    pub fallback_reason: Option<String>,
}

#[cfg(target_os = "windows")]
pub struct WasapiOutput {
    client: windows::Win32::Media::Audio::IAudioClient,
    render_client: windows::Win32::Media::Audio::IAudioRenderClient,
    event: windows::Win32::Foundation::HANDLE,
    pub info: OutputNegotiated,
    pack_buf: Vec<u8>,
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::ffi::c_void;
    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioClient, IAudioRenderClient, IMMDevice, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_EVENTCALLBACK, WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ,
    };
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

    const AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_HR: i32 = 0x8889_0019u32 as i32;
    const KSDATAFORMAT_SUBTYPE_PCM: GUID =
        GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID =
        GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 0x0003;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SPEAKER_STEREO: u32 = 0x3;

    #[repr(C, packed)]
    struct WaveFormatExtensible {
        format: WAVEFORMATEX,
        valid_bits_per_sample: u16,
        channel_mask: u32,
        sub_format: GUID,
    }

    fn channel_mask_for(channels: u16) -> u32 {
        match channels {
            1 => 0x4,
            2 => SPEAKER_STEREO,
            _ => (1u32 << channels.min(8)) - 1,
        }
    }

    fn build_extensible_pcm(sr: u32, ch: u16, fmt: PcmOutputFormat) -> WaveFormatExtensible {
        let cbits = fmt.container_bits();
        let vbits = fmt.valid_bits();
        let block_align = ch * (cbits / 8);
        WaveFormatExtensible {
            format: WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_EXTENSIBLE,
                nChannels: ch,
                nSamplesPerSec: sr,
                nAvgBytesPerSec: sr * block_align as u32,
                nBlockAlign: block_align,
                wBitsPerSample: cbits,
                cbSize: 22,
            },
            valid_bits_per_sample: vbits,
            channel_mask: channel_mask_for(ch),
            sub_format: KSDATAFORMAT_SUBTYPE_PCM,
        }
    }

    unsafe fn read_friendly_name(device: &IMMDevice) -> String {
        let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
            return "当前音频设备".to_string();
        };
        let Ok(prop) = store.GetValue(&PKEY_Device_FriendlyName) else {
            return "当前音频设备".to_string();
        };
        if let Ok(pw) = PropVariantToStringAlloc(&prop) {
            let s = pw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(pw.0 as *const c_void));
            if !s.trim().is_empty() {
                return s;
            }
        }
        "当前音频设备".to_string()
    }

    unsafe fn pick_device(device_id: Option<&str>) -> Result<IMMDevice, String> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("无法初始化 Core Audio: {e}"))?;
        let dev = if let Some(id) = device_id {
            if !id.is_empty() && id != "default" {
                let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                enumerator
                    .GetDevice(PCWSTR(wide.as_ptr()))
                    .or_else(|_| enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia))
            } else {
                enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
            }
        } else {
            enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
        };
        dev.map_err(|e| format!("未找到可用音频输出设备: {e}"))
    }

    unsafe fn negotiate_exclusive(
        client: &IAudioClient,
        source_sr: u32,
        channels: u16,
        prefer_24_plus: bool,
    ) -> Option<(u32, PcmOutputFormat)> {
        let mut native_sr = 48000u32;
        if let Ok(mix_ptr) = client.GetMixFormat() {
            if !mix_ptr.is_null() {
                let mix = *mix_ptr;
                if mix.nSamplesPerSec >= 44100 {
                    native_sr = mix.nSamplesPerSec;
                }
                CoTaskMemFree(Some(mix_ptr as *const c_void));
            }
        }
        let mut sr_list = vec![source_sr];
        for fb in [native_sr, 48000u32, 44100u32] {
            if !sr_list.contains(&fb) {
                sr_list.push(fb);
            }
        }
        let fmts: &[PcmOutputFormat] = if prefer_24_plus {
            &[
                PcmOutputFormat::I24In32,
                PcmOutputFormat::I32,
                PcmOutputFormat::I24Packed,
                PcmOutputFormat::I16,
            ]
        } else {
            &[
                PcmOutputFormat::I16,
                PcmOutputFormat::I24In32,
                PcmOutputFormat::I32,
                PcmOutputFormat::I24Packed,
            ]
        };

        for &sr in &sr_list {
            for &pf in fmts {
                let ext = build_extensible_pcm(sr, channels, pf);
                let ptr = (&ext as *const WaveFormatExtensible) as *const WAVEFORMATEX;
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, ptr, None)
                    .is_ok()
                {
                    return Some((sr, pf));
                }
            }
            if channels <= 2 {
                let block_align = channels * 2;
                let pcm = WAVEFORMATEX {
                    wFormatTag: WAVE_FORMAT_PCM as u16,
                    nChannels: channels,
                    nSamplesPerSec: sr,
                    nAvgBytesPerSec: sr * block_align as u32,
                    nBlockAlign: block_align,
                    wBitsPerSample: 16,
                    cbSize: 0,
                };
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &pcm, None)
                    .is_ok()
                {
                    return Some((sr, PcmOutputFormat::I16));
                }
            }
        }
        None
    }

    unsafe fn init_exclusive(
        device: &IMMDevice,
        device_name: &str,
        source_sr: u32,
        source_ch: u16,
        source_bits: u16,
    ) -> Result<WasapiOutput, String> {
        let probe: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("激活 WASAPI 客户端失败: {e}"))?;
        let out_ch = if source_ch == 1 { 1 } else { 2 };
        let Some((out_sr, pcm_fmt)) = negotiate_exclusive(&probe, source_sr, out_ch, source_bits >= 24)
        else {
            return Err("设备驱动不支持 WASAPI 独占模式".to_string());
        };
        drop(probe);

        let ext = build_extensible_pcm(out_sr, out_ch, pcm_fmt);
        let fmt_ptr = (&ext as *const WaveFormatExtensible) as *const WAVEFORMATEX;

        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("激活 WASAPI 独占客户端失败: {e}"))?;
        let mut default_period: i64 = 0;
        let mut min_period: i64 = 0;
        let _ = client.GetDevicePeriod(Some(&mut default_period), Some(&mut min_period));
        let mut hns = if default_period > 0 {
            default_period
        } else {
            100_000
        };

        let mut res = client.Initialize(
            AUDCLNT_SHAREMODE_EXCLUSIVE,
            AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
            hns,
            hns,
            fmt_ptr,
            None,
        );

        let active_client = if let Err(ref e) = res {
            if e.code().0 == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_HR {
                let aligned_frames = client
                    .GetBufferSize()
                    .map_err(|e2| format!("读取硬件对齐缓冲失败: {e2}"))?;
                hns = ((10_000_000.0 * aligned_frames as f64) / out_sr as f64 + 0.5) as i64;
                drop(client);
                let client2: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e2| format!("重激活 WASAPI 独占客户端失败: {e2}"))?;
                res = client2.Initialize(
                    AUDCLNT_SHAREMODE_EXCLUSIVE,
                    AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    hns,
                    hns,
                    fmt_ptr,
                    None,
                );
                res.map_err(|e2| format!("设备拒绝独占初始化: {e2}"))?;
                client2
            } else {
                return Err(format!("设备拒绝独占初始化: {e}"));
            }
        } else {
            client
        };

        let buffer_frames = active_client
            .GetBufferSize()
            .map_err(|e| format!("获取独占缓冲帧数失败: {e}"))?;
        let event = CreateEventW(None, false, false, None)
            .map_err(|e| format!("创建 WASAPI 回调事件失败: {e}"))?;
        if let Err(e) = active_client.SetEventHandle(event) {
            let _ = CloseHandle(event);
            return Err(format!("绑定 WASAPI 事件失败: {e}"));
        }
        let render_client: IAudioRenderClient = match active_client.GetService() {
            Ok(rc) => rc,
            Err(e) => {
                let _ = CloseHandle(event);
                return Err(format!("获取 IAudioRenderClient 失败: {e}"));
            }
        };

        let frame_bytes = out_ch as usize * pcm_fmt.bytes_per_sample();
        Ok(WasapiOutput {
            client: active_client,
            render_client,
            event,
            info: OutputNegotiated {
                actual_mode: EngineOutputMode::Exclusive,
                device_name: device_name.to_string(),
                sample_rate_hz: out_sr,
                channels: out_ch,
                format: pcm_fmt,
                buffer_frames,
                fallback_reason: None,
            },
            pack_buf: Vec::with_capacity(buffer_frames as usize * frame_bytes),
        })
    }

    unsafe fn detect_mix_format(mix_ptr: *const WAVEFORMATEX) -> (u32, u16, PcmOutputFormat) {
        let mix = *mix_ptr;
        let sr = mix.nSamplesPerSec.max(44100);
        let ch = mix.nChannels.clamp(1, 2);
        let tag = mix.wFormatTag;
        let fmt = if tag == WAVE_FORMAT_IEEE_FLOAT && mix.wBitsPerSample == 32 {
            PcmOutputFormat::F32Shared
        } else if tag == WAVE_FORMAT_EXTENSIBLE {
            let ext = &*(mix_ptr as *const WaveFormatExtensible);
            let sub = ext.sub_format;
            if sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT && mix.wBitsPerSample == 32 {
                PcmOutputFormat::F32Shared
            } else if mix.wBitsPerSample == 16 {
                PcmOutputFormat::I16
            } else {
                PcmOutputFormat::I32
            }
        } else if mix.wBitsPerSample == 16 {
            PcmOutputFormat::I16
        } else {
            PcmOutputFormat::F32Shared
        };
        (sr, ch, fmt)
    }

    unsafe fn init_shared(
        device: &IMMDevice,
        device_name: &str,
        fallback_reason: Option<String>,
    ) -> Result<WasapiOutput, String> {
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("激活 WASAPI 共享客户端失败: {e}"))?;
        let mix_ptr = client
            .GetMixFormat()
            .map_err(|e| format!("读取设备 MixFormat 失败: {e}"))?;
        if mix_ptr.is_null() {
            return Err("设备返回空的 MixFormat".to_string());
        }
        let (sr, ch, pcm_fmt) = detect_mix_format(mix_ptr);
        // 40ms shared buffer for smooth playback without stutter under load
        let res = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
            400_000,
            0,
            mix_ptr,
            None,
        );
        CoTaskMemFree(Some(mix_ptr as *const c_void));
        res.map_err(|e| format!("初始化 WASAPI 共享模式失败: {e}"))?;

        let buffer_frames = client
            .GetBufferSize()
            .map_err(|e| format!("读取共享缓冲大小失败: {e}"))?;
        let event = CreateEventW(None, false, false, None)
            .map_err(|e| format!("创建共享回调事件失败: {e}"))?;
        if let Err(e) = client.SetEventHandle(event) {
            let _ = CloseHandle(event);
            return Err(format!("绑定共享事件失败: {e}"));
        }
        let render_client: IAudioRenderClient = match client.GetService() {
            Ok(rc) => rc,
            Err(e) => {
                let _ = CloseHandle(event);
                return Err(format!("获取共享 IAudioRenderClient 失败: {e}"));
            }
        };

        let frame_bytes = ch as usize * pcm_fmt.bytes_per_sample();
        Ok(WasapiOutput {
            client,
            render_client,
            event,
            info: OutputNegotiated {
                actual_mode: EngineOutputMode::Shared,
                device_name: device_name.to_string(),
                sample_rate_hz: sr,
                channels: ch,
                format: pcm_fmt,
                buffer_frames,
                fallback_reason,
            },
            pack_buf: Vec::with_capacity(buffer_frames as usize * frame_bytes),
        })
    }

    impl WasapiOutput {
        pub fn open(
            device_id: Option<&str>,
            requested_mode: EngineOutputMode,
            source_sr: u32,
            source_ch: u16,
            source_bits: u16,
        ) -> Result<Self, String> {
            unsafe {
                let device = pick_device(device_id)?;
                let device_name = read_friendly_name(&device);

                if requested_mode == EngineOutputMode::Exclusive {
                    match init_exclusive(&device, &device_name, source_sr, source_ch, source_bits) {
                        Ok(out) => return Ok(out),
                        Err(reason) => {
                            // Gracefully fall back to native Rust WASAPI shared mode
                            return init_shared(&device, &device_name, Some(reason));
                        }
                    }
                }
                init_shared(&device, &device_name, None)
            }
        }

        pub fn prime_silence(&self) {
            unsafe {
                let frames = self.info.buffer_frames;
                let frame_bytes =
                    self.info.channels as usize * self.info.format.bytes_per_sample();
                if let Ok(ptr) = self.render_client.GetBuffer(frames) {
                    std::ptr::write_bytes(ptr, 0, frames as usize * frame_bytes);
                    let _ = self.render_client.ReleaseBuffer(frames, 0);
                }
            }
        }

        pub fn start(&self) -> Result<(), String> {
            unsafe {
                self.client
                    .Start()
                    .map_err(|e| format!("启动 WASAPI 流失败: {e}"))
            }
        }

        pub fn stop(&self) {
            unsafe {
                let _ = self.client.Stop();
            }
        }

        pub fn reset(&self) {
            unsafe {
                let _ = self.client.Reset();
            }
        }

        pub fn wait_ready(&self, timeout_ms: u32) -> bool {
            unsafe { WaitForSingleObject(self.event, timeout_ms) == WAIT_OBJECT_0 }
        }

        pub fn available_frames(&self) -> Result<u32, String> {
            unsafe {
                if self.info.actual_mode == EngineOutputMode::Exclusive {
                    return Ok(self.info.buffer_frames);
                }
                let padding = self
                    .client
                    .GetCurrentPadding()
                    .map_err(|e| format!("读取音频缓冲水位失败: {e}"))?;
                Ok(self.info.buffer_frames.saturating_sub(padding))
            }
        }

        pub fn write_frames(&mut self, frames_to_write: u32, interleaved_f32: &[f32]) -> Result<(), String> {
            if frames_to_write == 0 {
                return Ok(());
            }
            let ch = self.info.channels as usize;
            let frame_bytes = ch * self.info.format.bytes_per_sample();
            pack_pcm_samples(interleaved_f32, self.info.format, &mut self.pack_buf);
            unsafe {
                let ptr = self
                    .render_client
                    .GetBuffer(frames_to_write)
                    .map_err(|e| format!("获取硬件缓冲失败: {e}"))?;
                let total_bytes = frames_to_write as usize * frame_bytes;
                let copy_len = self.pack_buf.len().min(total_bytes);
                if copy_len > 0 {
                    std::ptr::copy_nonoverlapping(self.pack_buf.as_ptr(), ptr, copy_len);
                }
                if copy_len < total_bytes {
                    std::ptr::write_bytes(ptr.add(copy_len), 0, total_bytes - copy_len);
                }
                self.render_client
                    .ReleaseBuffer(frames_to_write, 0)
                    .map_err(|e| format!("提交硬件缓冲失败: {e}"))?;
            }
            Ok(())
        }
    }

    impl Drop for WasapiOutput {
        fn drop(&mut self) {
            unsafe {
                let _ = self.client.Stop();
                if self.event != HANDLE::default() {
                    let _ = CloseHandle(self.event);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_all_wasapi_formats_accurately() {
        let samples = [0.0f32, 0.5, -1.0];
        let mut out = Vec::new();

        pack_pcm_samples(&samples, PcmOutputFormat::F32Shared, &mut out);
        assert_eq!(out.len(), 12);
        assert_eq!(f32::from_le_bytes([out[4], out[5], out[6], out[7]]), 0.5);

        pack_pcm_samples(&samples, PcmOutputFormat::I16, &mut out);
        assert_eq!(out.len(), 6);
        assert_eq!(i16::from_le_bytes([out[4], out[5]]), -32767);

        pack_pcm_samples(&samples, PcmOutputFormat::I24In32, &mut out);
        assert_eq!(out.len(), 12);
        assert_eq!(out[4], 0);
        assert_eq!(out[8], 0);

        pack_pcm_samples(&samples, PcmOutputFormat::I24Packed, &mut out);
        assert_eq!(out.len(), 9);

        pack_pcm_samples(&samples, PcmOutputFormat::I32, &mut out);
        assert_eq!(out.len(), 12);
        let max_neg = i32::from_le_bytes([out[8], out[9], out[10], out[11]]);
        assert_eq!(max_neg, -2_147_483_647);
    }
}
