//! SQLite WAL Persistence Layer.

use rusqlite::{params, Connection};
use std::path::Path;
use std::sync::Mutex;

pub struct MeloStorage {
    conn: Mutex<Connection>,
}

impl MeloStorage {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() { let _ = std::fs::create_dir_all(parent); }
        let conn = Connection::open(db_path).map_err(|e| format!("SQLite open failed: {e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS kv_settings (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
             );
             CREATE TABLE IF NOT EXISTS playlists (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 cover_url TEXT,
                 created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
             );
             CREATE TABLE IF NOT EXISTS playlist_items (
                 playlist_id TEXT NOT NULL,
                 track_id TEXT NOT NULL,
                 position INTEGER NOT NULL,
                 track_json TEXT NOT NULL,
                 PRIMARY KEY (playlist_id, track_id)
             );",
        )
        .map_err(|e| format!("SQLite schema init failed: {e}"))?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn kv_get(&self, key: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        conn.query_row("SELECT value FROM kv_settings WHERE key = ?1", params![key], |r| r.get(0)).ok()
    }

    pub fn kv_set(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "Lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO kv_settings (key, value, updated_at) VALUES (?1, ?2, strftime('%s','now'))
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn kv_roundtrip_works() {
        let p = std::env::temp_dir().join("melo_storage_test.db");
        let _ = std::fs::remove_file(&p);
        let st = MeloStorage::open(&p).unwrap();
        st.kv_set("theme", "dark").unwrap();
        assert_eq!(st.kv_get("theme").as_deref(), Some("dark"));
        let _ = std::fs::remove_file(&p);
    }
}
