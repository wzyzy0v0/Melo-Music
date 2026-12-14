use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[cfg(target_os = "windows")]
mod win_audio {
    use super::AudioOutputDevice;
    use std::ffi::c_void;
    use windows::core::{GUID, HRESULT, PCWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::{
        eConsole, eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
        DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
        STGM_READ,
    };

    // Undocumented but standard Windows PolicyConfig COM interface used by EarTrumpet / SoundSwitch
    const CLSID_POLICY_CONFIG_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
    const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

    #[repr(C)]
    struct PolicyConfigVtbl {
        // IUnknown (3)
        query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        // IPolicyConfig (10 methods before SetDefaultEndpoint)
        _reserved: [*const c_void; 10],
        set_default_endpoint: unsafe extern "system" fn(*mut c_void, PCWSTR, u32) -> HRESULT,
    }

    pub fn list_devices() -> Vec<AudioOutputDevice> {
        let mut out = Vec::new();
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return out;
            };

            let default_id = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .ok()
                .and_then(|dev| dev.GetId().ok())
                .map(|pw| {
                    let s = pw.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(pw.0 as *const c_void));
                    s
                })
                .unwrap_or_default();

            let Ok(collection) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
                return out;
            };
            let count = collection.GetCount().unwrap_or(0);
            for i in 0..count {
                let Ok(device) = collection.Item(i) else {
                    continue;
                };
                let id = match device.GetId() {
                    Ok(pw) => {
                        let s = pw.to_string().unwrap_or_default();
                        CoTaskMemFree(Some(pw.0 as *const c_void));
                        s
                    }
                    Err(_) => continue,
                };

                let mut friendly_name = String::new();
                if let Ok(store) = device.OpenPropertyStore(STGM_READ) {
                    if let Ok(pv) = store.GetValue(&PKEY_Device_FriendlyName) {
                        if let Ok(pw) = PropVariantToStringAlloc(&pv) {
                            friendly_name = pw.to_string().unwrap_or_default();
                            CoTaskMemFree(Some(pw.0 as *const c_void));
                        }
                    }
                }
                if friendly_name.trim().is_empty() {
                    friendly_name = format!("音频输出设备 {}", i + 1);
                }

                out.push(AudioOutputDevice {
                    is_default: !default_id.is_empty() && id == default_id,
                    id,
                    name: friendly_name,
                });
            }
        }
        out
    }

    pub fn set_default_device(device_id: &str) -> Result<(), String> {
        let trimmed = device_id.trim();
        if trimmed.is_empty() || trimmed == "default" {
            return Ok(());
        }
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut raw_ptr: *mut c_void = std::ptr::null_mut();
            let hr = windows::Win32::System::Com::CoCreateInstance::<_, windows::core::IUnknown>(
                &CLSID_POLICY_CONFIG_CLIENT,
                None,
                CLSCTX_ALL,
            );
            let unk = hr.map_err(|e| format!("初始化音频策略接口失败: {}", e))?;
            let q_hr = windows::core::Interface::query(&unk, &IID_POLICY_CONFIG, &mut raw_ptr);
            if q_hr.is_err() || raw_ptr.is_null() {
                return Err("系统不支持直接切换默认音频输出设备".to_string());
            }

            let vtbl = *(raw_ptr as *const *const PolicyConfigVtbl);
            let mut wide: Vec<u16> = trimmed.encode_utf16().collect();
            wide.push(0);
            let pw = PCWSTR(wide.as_ptr());

            let r1 = ((*vtbl).set_default_endpoint)(raw_ptr, pw, eConsole.0 as u32);
            let r2 = ((*vtbl).set_default_endpoint)(raw_ptr, pw, eMultimedia.0 as u32);
            ((*vtbl).release)(raw_ptr);

            if r1.is_err() && r2.is_err() {
                return Err("切换音频输出设备失败".to_string());
            }
            Ok(())
        }
    }
}

pub fn list_audio_output_devices() -> Vec<AudioOutputDevice> {
    #[cfg(target_os = "windows")]
    {
        win_audio::list_devices()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

pub fn set_default_audio_output_device(device_id: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_audio::set_default_device(device_id)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = device_id;
        Ok(())
    }
}
