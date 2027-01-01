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
    pub device_id: String,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub format: PcmOutputFormat,
    #[allow(dead_code)]
    pub buffer_frames: u32,
    pub fallback_reason: Option<String>,
}

#[cfg(target_os = "windows")]
pub struct WasapiOutput {
    audio_client: wasapi::AudioClient,
    render_client: wasapi::AudioRenderClient,
    event_handle: wasapi::Handle,
    pub info: OutputNegotiated,
    pack_buf: Vec<u8>,
}

#[cfg(target_os = "windows")]
impl Drop for WasapiOutput {
    fn drop(&mut self) {
        let _ = self.audio_client.stop_stream();
    }
}

#[cfg(target_os = "windows")]
impl WasapiOutput {
    pub fn current_default_device_id() -> Option<String> {
        let _ = wasapi::initialize_mta();
        let enumerator = wasapi::DeviceEnumerator::new().ok()?;
        let device = enumerator.get_default_device(wasapi::Direction::Render).ok()?;
        device.get_id().ok()
    }

    fn resolve_device(device_id: Option<&str>) -> Result<(wasapi::Device, String, String), String> {
        let enumerator = wasapi::DeviceEnumerator::new()
            .map_err(|e| format!("初始化 WASAPI 设备枚举器失败: {e}"))?;
        let device = if let Some(id) = device_id.map(str::trim).filter(|s| !s.is_empty() && *s != "default") {
            enumerator
                .get_device(id)
                .or_else(|_| enumerator.get_default_device(wasapi::Direction::Render))
                .map_err(|e| format!("找不到音频输出设备: {e}"))?
        } else {
            enumerator
                .get_default_device(wasapi::Direction::Render)
                .map_err(|e| format!("找不到默认音频输出设备: {e}"))?
        };
        let resolved_id = device.get_id().unwrap_or_default();
        let name = device
            .get_friendlyname()
            .unwrap_or_else(|_| "Windows 音频输出".to_string());
        Ok((device, resolved_id, name))
    }

    fn format_from_waveformat(wf: &wasapi::WaveFormat) -> PcmOutputFormat {
        let bits = wf.get_bitspersample();
        let valid = wf.get_validbitspersample();
        match wf.get_subformat() {
            Ok(wasapi::SampleType::Float) => PcmOutputFormat::F32Shared,
            _ => match (bits, valid) {
                (16, _) => PcmOutputFormat::I16,
                (24, _) => PcmOutputFormat::I24Packed,
                (32, 24) => PcmOutputFormat::I24In32,
                _ => PcmOutputFormat::I32,
            },
        }
    }

    fn open_shared(
        device: &wasapi::Device,
        device_id: &str,
        device_name: &str,
        fallback_reason: Option<String>,
    ) -> Result<Self, String> {
        let mut audio_client = device
            .get_iaudioclient()
            .map_err(|e| format!("无法获取共享模式 IAudioClient: {e}"))?;
        let mix_fmt = audio_client
            .get_mixformat()
            .map_err(|e| format!("无法读取系统混音格式: {e}"))?;
        let (def_period, _) = audio_client.get_device_period().unwrap_or((100_000, 30_000));
        let buf_hns = def_period.max(800_000); // ~80ms cushion prevents cold-start shared-mode underrun static
        let mode = wasapi::StreamMode::EventsShared {
            autoconvert: false,
            buffer_duration_hns: buf_hns,
        };
        audio_client
            .initialize_client(&mix_fmt, wasapi::Direction::Render, mode, None)
            .map_err(|e| format!("初始化 WASAPI 共享流失败: {e}"))?;
        let event_handle = audio_client
            .set_get_eventhandle()
            .map_err(|e| format!("创建共享模式事件句柄失败: {e}"))?;
        let buffer_frames = audio_client
            .get_buffer_size()
            .map_err(|e| format!("读取共享缓冲大小失败: {e}"))?;
        let render_client = audio_client
            .get_audiorenderclient()
            .map_err(|e| format!("无法获取共享模式 RenderClient: {e}"))?;

        let fmt = Self::format_from_waveformat(&mix_fmt);
        let sr = mix_fmt.get_samplespersec();
        let ch = mix_fmt.get_nchannels();
        let info = OutputNegotiated {
            actual_mode: EngineOutputMode::Shared,
            device_id: device_id.to_string(),
            device_name: device_name.to_string(),
            sample_rate_hz: sr,
            channels: ch,
            format: fmt,
            buffer_frames,
            fallback_reason,
        };

        Ok(Self {
            audio_client,
            render_client,
            event_handle,
            info,
            pack_buf: Vec::with_capacity(buffer_frames as usize * ch as usize * fmt.bytes_per_sample()),
        })
    }

    fn open_exclusive(
        device: &wasapi::Device,
        device_id: &str,
        device_name: &str,
        source_sr: u32,
        source_ch: u16,
        source_bits: u16,
    ) -> Result<Self, String> {
        let ch = source_ch.clamp(1, 2) as usize;
        let mut sr_candidates = vec![source_sr];
        for sr in [48000u32, 44100, 96000, 88200] {
            if !sr_candidates.contains(&sr) {
                sr_candidates.push(sr);
            }
        }
        let bit_candidates: &[(usize, usize, PcmOutputFormat)] = if source_bits <= 16 {
            &[
                (16, 16, PcmOutputFormat::I16),
                (32, 24, PcmOutputFormat::I24In32),
                (32, 32, PcmOutputFormat::I32),
                (24, 24, PcmOutputFormat::I24Packed),
            ]
        } else {
            &[
                (32, 24, PcmOutputFormat::I24In32),
                (32, 32, PcmOutputFormat::I32),
                (24, 24, PcmOutputFormat::I24Packed),
                (16, 16, PcmOutputFormat::I16),
            ]
        };

        let mut last_err = String::from("硬件未接受任何独占 PCM 格式");
        for &sr in &sr_candidates {
            for &(store_bits, valid_bits, pcm_fmt) in bit_candidates {
                let mut audio_client = match device.get_iaudioclient() {
                    Ok(c) => c,
                    Err(e) => {
                        last_err = format!("获取独占 IAudioClient 失败: {e}");
                        continue;
                    }
                };
                let candidate_wf = wasapi::WaveFormat::new(
                    store_bits,
                    valid_bits,
                    wasapi::SampleType::Int,
                    sr as usize,
                    ch,
                    None,
                );
                let accepted_wf = match audio_client.is_supported_exclusive_with_quirks(&candidate_wf) {
                    Ok(wf) => wf,
                    Err(e) => {
                        last_err = format!("{e}");
                        continue;
                    }
                };
                let (def_period, min_period) = audio_client.get_device_period().unwrap_or((100_000, 30_000));
                let period_hns = def_period.max(min_period).max(100_000);
                let mode = wasapi::StreamMode::EventsExclusive { period_hns };
                if let Err(e) = audio_client.initialize_client(&accepted_wf, wasapi::Direction::Render, mode, None) {
                    last_err = format!("独占初始化失败: {e}");
                    continue;
                }
                let event_handle = match audio_client.set_get_eventhandle() {
                    Ok(h) => h,
                    Err(e) => {
                        last_err = format!("创建独占事件句柄失败: {e}");
                        continue;
                    }
                };
                let buffer_frames = match audio_client.get_buffer_size() {
                    Ok(n) => n,
                    Err(e) => {
                        last_err = format!("读取独占缓冲大小失败: {e}");
                        continue;
                    }
                };
                let render_client = match audio_client.get_audiorenderclient() {
                    Ok(rc) => rc,
                    Err(e) => {
                        last_err = format!("获取独占 RenderClient 失败: {e}");
                        continue;
                    }
                };
                let ch_out = accepted_wf.get_nchannels();
                let pack_cap = buffer_frames as usize * ch_out as usize * pcm_fmt.bytes_per_sample();
                let info = OutputNegotiated {
                    actual_mode: EngineOutputMode::Exclusive,
                    device_id: device_id.to_string(),
                    device_name: device_name.to_string(),
                    sample_rate_hz: accepted_wf.get_samplespersec(),
                    channels: ch_out,
                    format: pcm_fmt,
                    buffer_frames,
                    fallback_reason: None,
                };
                return Ok(Self {
                    audio_client,
                    render_client,
                    event_handle,
                    info,
                    pack_buf: Vec::with_capacity(pack_cap),
                });
            }
        }
        Err(last_err)
    }

    pub fn open(
        device_id: Option<&str>,
        requested_mode: EngineOutputMode,
        source_sr: u32,
        source_ch: u16,
        source_bits: u16,
    ) -> Result<Self, String> {
        let _ = wasapi::initialize_mta();
        let (device, resolved_id, device_name) = Self::resolve_device(device_id)?;
        if requested_mode == EngineOutputMode::Exclusive {
            match Self::open_exclusive(
                &device,
                &resolved_id,
                &device_name,
                source_sr,
                source_ch,
                source_bits,
            ) {
                Ok(out) => Ok(out),
                Err(reason) => Self::open_shared(&device, &resolved_id, &device_name, Some(reason)),
            }
        } else {
            Self::open_shared(&device, &resolved_id, &device_name, None)
        }
    }

    pub fn prime_silence(&self) {
        if let Ok(avail) = self.available_frames() {
            if avail > 0 {
                let bytes = avail as usize * self.info.channels as usize * self.info.format.bytes_per_sample();
                let zeros = vec![0u8; bytes];
                let silent_flag = wasapi::BufferFlags {
                    silent: true,
                    ..wasapi::BufferFlags::none()
                };
                let _ = self.render_client.write_to_device(&zeros, Some(silent_flag));
            }
        }
    }

    pub fn start(&self) -> Result<(), String> {
        self.audio_client
            .start_stream()
            .map_err(|e| format!("启动 WASAPI 输出失败: {e}"))
    }

    pub fn stop(&self) {
        let _ = self.audio_client.stop_stream();
    }

    pub fn reset(&self) {
        let _ = self.audio_client.reset_stream();
    }

    pub fn wait_ready(&self, timeout_ms: u32) -> bool {
        self.event_handle.wait_for_event(timeout_ms).is_ok()
    }

    pub fn available_frames(&self) -> Result<u32, String> {
        self.audio_client
            .get_available_space_in_frames()
            .map_err(|e| format!("读取可用音频帧失败: {e}"))
    }

    pub fn write_frames(&mut self, frames: u32, interleaved_f32: &[f32]) -> Result<(), String> {
        let total_samples = frames as usize * self.info.channels as usize;
        let slice = &interleaved_f32[..total_samples.min(interleaved_f32.len())];
        pack_pcm_samples(slice, self.info.format, &mut self.pack_buf);
        let expected_bytes = total_samples * self.info.format.bytes_per_sample();
        if self.pack_buf.len() < expected_bytes {
            self.pack_buf.resize(expected_bytes, 0);
        }
        self.render_client
            .write_to_device(&self.pack_buf[..expected_bytes], None)
            .map_err(|e| format!("写入 WASAPI 音频缓冲失败: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_all_wasapi_formats_accurately() {
        let samples = [0.0f32, 0.5, -0.5, 1.0];
        let mut buf = Vec::new();

        pack_pcm_samples(&samples, PcmOutputFormat::F32Shared, &mut buf);
        assert_eq!(buf.len(), 16);

        pack_pcm_samples(&samples, PcmOutputFormat::I16, &mut buf);
        assert_eq!(buf.len(), 8);
        assert_eq!(i16::from_le_bytes([buf[0], buf[1]]), 0);
        assert_eq!(i16::from_le_bytes([buf[6], buf[7]]), 32767);

        pack_pcm_samples(&samples, PcmOutputFormat::I24Packed, &mut buf);
        assert_eq!(buf.len(), 12);

        pack_pcm_samples(&samples, PcmOutputFormat::I24In32, &mut buf);
        assert_eq!(buf.len(), 16);
        assert_eq!(buf[0], 0);

        pack_pcm_samples(&samples, PcmOutputFormat::I32, &mut buf);
        assert_eq!(buf.len(), 16);
        assert_eq!(i32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]), i32::MAX);
    }
}
