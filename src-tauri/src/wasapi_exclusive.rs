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
pub fn probe_wasapi_exclusive(
    device_id: Option<String>,
    sample_rate_hz: Option<u32>,
    bit_depth: Option<u16>,
) -> WasapiExclusiveProbe {
    use windows::core::PCWSTR;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_SHAREMODE_EXCLUSIVE, WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let sr = sample_rate_hz.unwrap_or(44100).clamp(44100, 192000);
    let bits = match bit_depth.unwrap_or(24) {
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
                        sample_rate_hz: sr,
                        bit_depth: bits,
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
                    sample_rate_hz: sr,
                    bit_depth: bits,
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
                    sample_rate_hz: sr,
                    bit_depth: bits,
                    message: format!("无法激活 WASAPI 音频客户端: {}", err),
                };
            }
        };

        let channels = 2u16;
        let block_align = channels * (bits / 8);
        let fmt = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: channels,
            nSamplesPerSec: sr,
            nAvgBytesPerSec: sr * (block_align as u32),
            nBlockAlign: block_align,
            wBitsPerSample: bits,
            cbSize: 0,
        };

        let hr = client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &fmt, None);
        if hr.is_ok() {
            WasapiExclusiveProbe {
                supported: true,
                device_name: "当前选定音频设备".to_string(),
                sample_rate_hz: sr,
                bit_depth: bits,
                message: format!(
                    "硬件支持 WASAPI 独占直通 ({}-bit / {} kHz)",
                    bits,
                    sr as f32 / 1000.0
                ),
            }
        } else {
            // Try fallback 16-bit / 48kHz probe
            let fb_align = channels * 2;
            let fb = WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_PCM as u16,
                nChannels: channels,
                nSamplesPerSec: 48000,
                nAvgBytesPerSec: 48000 * (fb_align as u32),
                nBlockAlign: fb_align,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            if client
                .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &fb, None)
                .is_ok()
            {
                WasapiExclusiveProbe {
                    supported: true,
                    device_name: "当前选定音频设备".to_string(),
                    sample_rate_hz: 48000,
                    bit_depth: 16,
                    message: "硬件支持 WASAPI 独占直通 (16-bit / 48 kHz)".to_string(),
                }
            } else {
                WasapiExclusiveProbe {
                    supported: false,
                    device_name: "当前选定音频设备".to_string(),
                    sample_rate_hz: sr,
                    bit_depth: bits,
                    message: "该设备当前未允许独占模式（请检查 Windows 声音高级设置中的「允许应用程序独占控制该设备」）".to_string(),
                }
            }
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
        device_name: "Unsupported OS".to_string(),
        sample_rate_hz: sample_rate_hz.unwrap_or(44100),
        bit_depth: bit_depth.unwrap_or(16),
        message: "WASAPI 独占仅支持 Windows".to_string(),
    }
}
