use std::sync::Mutex;

const DEFAULT_CLIENT_ID: &str = "1312456890123456789";

pub struct DiscordRpcManager {
    inner: Mutex<RpcState>,
}

struct RpcState {
    enabled: bool,
    client_id: String,
    #[cfg(target_os = "windows")]
    pipe: Option<std::fs::File>,
}

impl DiscordRpcManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(RpcState {
                enabled: false,
                client_id: DEFAULT_CLIENT_ID.to_string(),
                #[cfg(target_os = "windows")]
                pipe: None,
            }),
        }
    }

    pub fn set_config(&self, enabled: bool, client_id: Option<String>) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        guard.enabled = enabled;
        if let Some(cid) = client_id {
            let trimmed = cid.trim();
            if !trimmed.is_empty() {
                guard.client_id = trimmed.to_string();
            }
        }
        if !enabled {
            #[cfg(target_os = "windows")]
            {
                guard.pipe = None;
            }
        }
    }

    pub fn update_activity(
        &self,
        title: String,
        artist: String,
        album: String,
        is_playing: bool,
        remaining_sec: u64,
    ) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if !guard.enabled {
            return;
        }
        #[cfg(target_os = "windows")]
        {
            if guard.pipe.is_none() {
                let cid = guard.client_id.clone();
                if let Some(mut f) = connect_discord_pipe(&cid) {
                    let _ = send_activity(&mut f, &title, &artist, &album, is_playing, remaining_sec);
                    guard.pipe = Some(f);
                }
                return;
            }
            if let Some(ref mut f) = guard.pipe {
                if send_activity(f, &title, &artist, &album, is_playing, remaining_sec).is_err() {
                    guard.pipe = None;
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (title, artist, album, is_playing, remaining_sec);
        }
    }

    pub fn clear(&self) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        #[cfg(target_os = "windows")]
        {
            guard.pipe = None;
        }
    }
}

#[cfg(target_os = "windows")]
fn write_frame(file: &mut std::fs::File, opcode: u32, payload: &str) -> std::io::Result<()> {
    use std::io::Write;
    let bytes = payload.as_bytes();
    let mut buf = Vec::with_capacity(8 + bytes.len());
    buf.extend_from_slice(&opcode.to_le_bytes());
    buf.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    buf.extend_from_slice(bytes);
    file.write_all(&buf)?;
    file.flush()
}

#[cfg(target_os = "windows")]
fn connect_discord_pipe(client_id: &str) -> Option<std::fs::File> {
    use std::fs::OpenOptions;
    use std::io::Read;

    for idx in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{}", idx);
        if let Ok(mut file) = OpenOptions::new().read(true).write(true).open(&path) {
            let hs = serde_json::json!({
                "v": 1,
                "client_id": client_id,
            })
            .to_string();
            if write_frame(&mut file, 0, &hs).is_ok() {
                let mut hdr = [0u8; 8];
                if file.read_exact(&mut hdr).is_ok() {
                    let len = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
                    if len > 0 && len < 65536 {
                        let mut body = vec![0u8; len];
                        let _ = file.read_exact(&mut body);
                    }
                    return Some(file);
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn send_activity(
    file: &mut std::fs::File,
    title: &str,
    artist: &str,
    album: &str,
    is_playing: bool,
    remaining_sec: u64,
) -> std::io::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut activity = serde_json::json!({
        "type": 2,
        "details": title,
        "state": if artist.is_empty() { "Melo" } else { artist },
        "assets": {
            "large_text": if album.is_empty() { "Melo" } else { album },
        }
    });

    if is_playing && remaining_sec > 0 {
        activity["timestamps"] = serde_json::json!({
            "start": now,
            "end": now + remaining_sec,
        });
    }

    let payload = serde_json::json!({
        "cmd": "SET_ACTIVITY",
        "args": {
            "pid": std::process::id(),
            "activity": activity,
        },
        "nonce": format!("melo-{}", now),
    })
    .to_string();

    write_frame(file, 1, &payload)
}
