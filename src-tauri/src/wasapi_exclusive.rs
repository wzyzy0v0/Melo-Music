use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WasapiExclusiveProbe {
    pub supported: bool,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub bit_depth: u16,
    pub message: String,
}

#[cfg(target_os = "windows")]
#[repr(C, packed)]
struct WaveFormatExtensible {
    format: windows::Win32::Media::Audio::WAVEFORMATEX,
    valid_bits_per_sample: u16,
    channel_mask: u32,
    sub_format: windows::core::GUID,
}

#[cfg(target_os = "windows")]
pub fn probe_wasapi_exclusive(
    device_id: Option<String>,
    sample_rate_hz: Option<u32>,
    bit_depth: Option<u16>,
) -> WasapiExclusiveProbe {
    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_SHAREMODE_EXCLUSIVE, WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    // KSDATAFORMAT_SUBTYPE_PCM = {00000001-0000-0010-8000-00aa00389b71}
    const KSDATAFORMAT_SUBTYPE_PCM: GUID =
        GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SPEAKER_STEREO: u32 = 0x3;

    let req_sr = sample_rate_hz.unwrap_or(44100).clamp(44100, 192000);
    let req_bits = match bit_depth.unwrap_or(24) {
        16 => 16u16,
        32 => 32u16,
        _ => 24u16,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            match CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) {
                Ok(e) => e,
                Err(err) => {
                    return WasapiExclusiveProbe {
                        supported: false,
                        device_name: "未知设备".to_string(),
                        sample_rate_hz: req_sr,
                        bit_depth: req_bits,
                        message: format!("无法初始化 Core Audio: {}", err),
                    };
                }
            };

        let device = if let Some(ref id) = device_id {
            if !id.is_empty() && id != "default" {
                let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                enumerator
                    .GetDevice(PCWSTR(wide.as_ptr()))
                    .or_else(|_| enumerator.GetDefaultAudioEndpoint(eRender, eConsole))
            } else {
                enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            }
        } else {
            enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
        };

        let device = match device {
            Ok(d) => d,
            Err(err) => {
                return WasapiExclusiveProbe {
                    supported: false,
                    device_name: "未检测到输出设备".to_string(),
                    sample_rate_hz: req_sr,
                    bit_depth: req_bits,
                    message: format!("未找到可用音频端点: {}", err),
                };
            }
        };

        let client: IAudioClient = match device.Activate(CLSCTX_ALL, None) {
            Ok(c) => c,
            Err(err) => {
                return WasapiExclusiveProbe {
                    supported: false,
                    device_name: "当前默认设备".to_string(),
                    sample_rate_hz: req_sr,
                    bit_depth: req_bits,
                    message: format!("无法激活 WASAPI 音频客户端: {}", err),
                };
            }
        };

        // 1. Query native MixFormat to discover the device's preferred sample rate & channel count
        let mut native_sr: u32 = 48000;
        let mut native_ch: u16 = 2;
        if let Ok(mix_ptr) = client.GetMixFormat() {
            if !mix_ptr.is_null() {
                let mix = *mix_ptr;
                if mix.nSamplesPerSec >= 44100 {
                    native_sr = mix.nSamplesPerSec;
                }
                if mix.nChannels >= 1 && mix.nChannels <= 8 {
                    native_ch = mix.nChannels;
                }
                // Try the device's own mix format directly first
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, mix_ptr, None)
                    .is_ok()
                {
                    let bits = mix.wBitsPerSample;
                    CoTaskMemFree(Some(mix_ptr as *const _));
                    return WasapiExclusiveProbe {
                        supported: true,
                        device_name: "当前选定音频设备".to_string(),
                        sample_rate_hz: native_sr,
                        bit_depth: bits,
                        message: format!(
                            "设备支持 WASAPI 独占直通 ({}-bit / {} kHz)，开启开关即可直通 DAC 输出",
                            bits,
                            native_sr as f32 / 1000.0
                        ),
                    };
                }
                CoTaskMemFree(Some(mix_ptr as *const _));
            }
        }

        // 2. Probe WAVEFORMATEXTENSIBLE PCM (covers 24-in-32 container, 32-bit, 24-packed, 16-bit)
        let sr_list: Vec<u32> = {
            let mut v = vec![req_sr, native_sr, 48000, 44100];
            v.dedup();
            v
        };
        let bit_configs: [(u16, u16); 4] = [
            (32, 24), // 24-bit padded in 32-bit container (most USB DACs & Windows drivers!)
            (32, 32), // 32-bit integer PCM
            (24, 24), // 24-bit packed PCM
            (16, 16), // 16-bit CD/DVD PCM
        ];

        for &cand_sr in &sr_list {
            for &(container_bits, valid_bits) in &bit_configs {
                let ch = if native_ch >= 2 { 2 } else { native_ch };
                let block_align = ch * (container_bits / 8);
                let ext = WaveFormatExtensible {
                    format: WAVEFORMATEX {
                        wFormatTag: WAVE_FORMAT_EXTENSIBLE,
                        nChannels: ch,
                        nSamplesPerSec: cand_sr,
                        nAvgBytesPerSec: cand_sr * (block_align as u32),
                        nBlockAlign: block_align,
                        wBitsPerSample: container_bits,
                        cbSize: 22,
                    },
                    valid_bits_per_sample: valid_bits,
                    channel_mask: if ch == 2 { SPEAKER_STEREO } else { 0x4 },
                    sub_format: KSDATAFORMAT_SUBTYPE_PCM,
                };
                let ptr = (&ext as *const WaveFormatExtensible) as *const WAVEFORMATEX;
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, ptr, None)
                    .is_ok()
                {
                    return WasapiExclusiveProbe {
                        supported: true,
                        device_name: "当前选定音频设备".to_string(),
                        sample_rate_hz: cand_sr,
                        bit_depth: valid_bits,
                        message: format!(
                            "设备支持 WASAPI 独占直通 ({}-bit / {} kHz)，开启开关即可直通 DAC 输出",
                            valid_bits,
                            cand_sr as f32 / 1000.0
                        ),
                    };
                }
            }
        }

        // 3. Fallback: classic WAVE_FORMAT_PCM 16-bit
        for &cand_sr in &sr_list {
            let ch = 2u16;
            let block_align = ch * 2;
            let fmt = WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_PCM as u16,
                nChannels: ch,
                nSamplesPerSec: cand_sr,
                nAvgBytesPerSec: cand_sr * (block_align as u32),
                nBlockAlign: block_align,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            if client
                .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &fmt, None)
                .is_ok()
            {
                return WasapiExclusiveProbe {
                    supported: true,
                    device_name: "当前选定音频设备".to_string(),
                    sample_rate_hz: cand_sr,
                    bit_depth: 16,
                    message: format!(
                        "设备支持 WASAPI 独占直通 (16-bit / {} kHz)，开启开关即可直通 DAC 输出",
                        cand_sr as f32 / 1000.0
                    ),
                };
            }
        }

        WasapiExclusiveProbe {
            supported: false,
            device_name: "当前选定音频设备".to_string(),
            sample_rate_hz: native_sr,
            bit_depth: req_bits,
            message: "当前音频设备驱动拒绝独占模式（部分蓝牙或虚拟声卡仅支持共享模式），已自动使用系统高质量输出".to_string(),
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn probe_wasapi_exclusive(
    _device_id: Option<String>,
    sample_rate_hz: Option<u32>,
    bit_depth: Option<u16>,
) -> WasapiExclusiveProbe {
    WasapiExclusiveProbe {
        supported: false,
        device_name: "非 Windows 平台".to_string(),
        sample_rate_hz: sample_rate_hz.unwrap_or(44100),
        bit_depth: bit_depth.unwrap_or(16),
        message: "仅 Windows 平台支持独占模式检测".to_string(),
    }
}
