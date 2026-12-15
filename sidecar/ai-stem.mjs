import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { initDataDir, STEM_CACHE_DIR, appendSidecarToken, getSanitizedChildEnv } from './paths.mjs';
import { applyCorsHeaders } from './security.mjs';

const BASE_DIR = initDataDir();
const AI_BIN_DIR = path.join(BASE_DIR, 'ai-bin');
const AI_ENV_DIR = path.join(BASE_DIR, 'ai-env');
const STEMS_CACHE_DIR = STEM_CACHE_DIR;
const WORKER_SCRIPT_PATH = path.join(BASE_DIR, 'melo_ultra_worker.py');
const MAX_CACHED_STEMS = 14;

const UV_RELEASE_URLS = [
  'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip',
  'https://gh-proxy.com/https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip',
];

const WORKER_PYTHON_SOURCE = `
import json
import os
import subprocess
import sys
from pathlib import Path

def run_beat_this(audio_path: str):
    result = {"bpm": 0.0, "beats": [], "downbeats": [], "beatEngine": "none"}
    try:
        from beat_this.inference import File2Beats
        f2b = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
        beats, downbeats = f2b(audio_path)
        beats_list = [round(float(x), 3) for x in beats] if beats is not None else []
        downbeats_list = [round(float(x), 3) for x in downbeats] if downbeats is not None else []
        bpm = 0.0
        if len(beats_list) >= 4:
            diffs = [beats_list[i+1] - beats_list[i] for i in range(len(beats_list)-1)]
            diffs = [d for d in diffs if 0.25 <= d <= 1.2]
            if diffs:
                diffs.sort()
                med = diffs[len(diffs)//2]
                if med > 0:
                    bpm = round(60.0 / med, 1)
        result = {
            "bpm": bpm,
            "beats": beats_list,
            "downbeats": downbeats_list,
            "beatEngine": "beat_this",
        }
    except Exception as e:
        result["beatError"] = str(e)[:160]
    return result

def run_demucs_4stem(audio_path: str, out_dir: str):
    cmd = [
        sys.executable, "-m", "demucs",
        "-n", "htdemucs",
        "--out", out_dir,
        audio_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"demucs exit {proc.returncode}")[-300:])

def main():
    if len(sys.argv) < 4:
        print("usage: melo_ultra_worker.py <audio_path> <out_dir> <meta_json_out>", file=sys.stderr)
        sys.exit(2)
    audio_path = sys.argv[1]
    out_dir = sys.argv[2]
    meta_out = sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)
    beat_info = run_beat_this(audio_path)
    run_demucs_4stem(audio_path, out_dir)
    Path(meta_out).write_text(json.dumps(beat_info, ensure_ascii=False), encoding="utf-8")

if __name__ == "__main__":
    main()
`.trimStart();

const setupState = {
  installing: false,
  progress: 0,
  stage: '',
  lastLog: '',
  error: '',
};

const activeJobs = new Map();

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function runProbe(cmd, args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        { timeout: timeoutMs, windowsHide: true, env: getSanitizedChildEnv() },
        (err, stdout, stderr) => {
        if (err) return resolve({ ok: false, out: String(stderr || stdout || '').trim() });
        resolve({ ok: true, out: String(stdout || stderr || '').trim() });
      });
    } catch {
      resolve({ ok: false, out: '' });
    }
  });
}

function spawnPromise(cmd, args, onLog, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      env: getSanitizedChildEnv(extraEnv),
    });
    let stderrTail = '';
    const handleChunk = (chunk) => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        const last = lines[lines.length - 1];
        stderrTail = last;
        if (onLog) onLog(last);
      }
    };
    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderrTail || `Exit code ${code}`));
    });
  });
}

async function resolveUvBinary() {
  const localUv = path.join(AI_BIN_DIR, 'uv.exe');
  if (fs.existsSync(localUv)) return localUv;
  const sysUv = await runProbe('uv', ['--version'], 3000);
  if (sysUv.ok) return 'uv';
  return null;
}

async function ensureUvBinary(onLog) {
  const existing = await resolveUvBinary();
  if (existing) return existing;

  ensureDir(AI_BIN_DIR);
  const zipPath = path.join(AI_BIN_DIR, 'uv.zip');
  let downloaded = false;
  let lastErr = '';

  for (const url of UV_RELEASE_URLS) {
    try {
      if (onLog) onLog(`下载便携运行时管理器 uv...`);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35000);
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'User-Agent': 'Melo-Music-Player/1.0' },
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length') || '0');
      const chunks = [];
      let loaded = 0;
      if (res.body) {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(Buffer.from(value));
          loaded += value.byteLength;
          if (total > 0) {
            setupState.progress = Math.min(20, Math.max(3, Math.round(3 + (loaded / total) * 17)));
          }
        }
      }
      const buf = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 1024 * 500) throw new Error('下载文件不完整');
      fs.writeFileSync(zipPath, buf);
      setupState.progress = 22;
      downloaded = true;
      break;
    } catch (e) {
      lastErr = e?.message || String(e);
    }
  }

  if (!downloaded) {
    throw new Error(`无法拉取便携运行时管理器 uv：${lastErr}`);
  }

  // Extract uv.exe via built-in PowerShell Expand-Archive
  await spawnPromise(
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${AI_BIN_DIR.replace(/'/g, "''")}' -Force`,
    ],
    onLog
  );
  try {
    fs.unlinkSync(zipPath);
  } catch {}

  const localUv = path.join(AI_BIN_DIR, 'uv.exe');
  if (!fs.existsSync(localUv)) {
    // Search nested subfolder if zip had one
    const entries = fs.readdirSync(AI_BIN_DIR, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const nested = path.join(AI_BIN_DIR, ent.name, 'uv.exe');
        if (fs.existsSync(nested)) {
          fs.copyFileSync(nested, localUv);
          break;
        }
      }
    }
  }
  if (!fs.existsSync(localUv)) {
    throw new Error('解压 uv.exe 失败');
  }
  return localUv;
}

async function detectEnvironment() {
  const venvPython = path.join(AI_ENV_DIR, 'Scripts', 'python.exe');
  let workerPython = null;
  let hasDemucs = false;
  let hasBeatThis = false;
  let engineLabel = '';

  const probePythonPackages = async (pyCmd, prefixArgs = []) => {
    const res = await runProbe(
      pyCmd,
      [
        ...prefixArgs,
        '-c',
        'import importlib.util as u; print("D=" + str(bool(u.find_spec("demucs"))) + ";B=" + str(bool(u.find_spec("beat_this"))))',
      ],
      6000
    );
    if (!res.ok) return { demucs: false, beatThis: false };
    return {
      demucs: res.out.includes('D=True'),
      beatThis: res.out.includes('B=True'),
    };
  };

  if (fs.existsSync(venvPython)) {
    const p = await probePythonPackages(venvPython);
    if (p.demucs) {
      workerPython = venvPython;
      hasDemucs = true;
      hasBeatThis = p.beatThis;
      engineLabel = p.beatThis
        ? 'Melo 独立便携环境 (htdemucs 4-stem + beat_this)'
        : 'Melo 独立便携环境 (htdemucs 4-stem)';
    }
  }

  let systemPython = null;
  let pythonVersion = '';
  for (const cand of ['python', 'py']) {
    const args = cand === 'py' ? ['-3', '--version'] : ['--version'];
    const p = await runProbe(cand, args, 3000);
    if (p.ok && /Python 3\./i.test(p.out)) {
      systemPython = cand;
      pythonVersion = p.out;
      break;
    }
  }

  if (!workerPython && systemPython) {
    const prefix = systemPython === 'py' ? ['-3'] : [];
    const p = await probePythonPackages(systemPython, prefix);
    if (p.demucs) {
      workerPython = systemPython;
      hasDemucs = true;
      hasBeatThis = p.beatThis;
      engineLabel = p.beatThis
        ? `${pythonVersion} (htdemucs 4-stem + beat_this)`
        : `${pythonVersion} (htdemucs 4-stem)`;
    }
  }

  const ff = await runProbe('ffmpeg', ['-version'], 3000);
  const uvPath = await resolveUvBinary();

  let cacheFiles = 0;
  let cacheBytes = 0;
  if (fs.existsSync(STEMS_CACHE_DIR)) {
    const entries = fs.readdirSync(STEMS_CACHE_DIR, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const sub = path.join(STEMS_CACHE_DIR, ent.name);
      const stems = ['vocals.wav', 'drums.wav', 'bass.wav', 'other.wav'];
      let ok = true;
      let sz = 0;
      for (const s of stems) {
        const fp = path.join(sub, s);
        if (!fs.existsSync(fp)) {
          ok = false;
          break;
        }
        sz += fs.statSync(fp).size;
      }
      if (ok) {
        cacheFiles++;
        cacheBytes += sz;
      }
    }
  }

  return {
    ready: Boolean(workerPython && hasDemucs),
    workerPython,
    workerPrefixArgs: workerPython === 'py' ? ['-3'] : [],
    hasDemucs,
    hasBeatThis,
    engine: engineLabel || '未安装',
    model: hasBeatThis ? 'htdemucs (4-stem) + beat_this' : 'htdemucs (4-stem)',
    pythonFound: Boolean(systemPython),
    pythonVersion: pythonVersion || '免装便携模式 (uv)',
    uvReady: Boolean(uvPath),
    ffmpegFound: ff.ok,
    cacheCount: cacheFiles,
    cacheBytes,
    installing: setupState.installing,
    progress: setupState.progress,
    stage: setupState.stage,
    lastLog: setupState.lastLog,
    error: setupState.error,
  };
}

function getStemCacheLimitBytes() {
  try {
    const cfgPath = path.join(BASE_DIR, 'cache-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const maxBytes = Number(parsed?.maxBytes);
      if (maxBytes === 0) return 0; // Unlimited
      if (Number.isFinite(maxBytes) && maxBytes > 0) {
        return Math.max(180 * 1024 * 1024, Math.floor(maxBytes * 0.25));
      }
    }
  } catch {}
  return 512 * 1024 * 1024;
}

function pruneOldCache() {
  if (!fs.existsSync(STEMS_CACHE_DIR)) return;
  const maxBytes = getStemCacheLimitBytes();
  if (maxBytes === 0) return; // User set unlimited cache
  const dirs = fs
    .readdirSync(STEMS_CACHE_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(STEMS_CACHE_DIR, d.name);
      let size = 0;
      try {
        for (const f of fs.readdirSync(full)) {
          try { size += fs.statSync(path.join(full, f)).size; } catch {}
        }
      } catch {}
      return { full, size, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  let used = 0;
  for (let i = 0; i < dirs.length; i++) {
    used += dirs[i].size;
    if (used > maxBytes && i >= MAX_CACHED_STEMS) {
      try {
        fs.rmSync(dirs[i].full, { recursive: true, force: true });
      } catch {}
    }
  }
}

async function runSetupAiEnv() {
  if (setupState.installing) return;
  setupState.installing = true;
  setupState.progress = 2;
  setupState.error = '';
  setupState.stage = '正在准备下载环境';
  setupState.lastLog = '';

  const bumpProgress = (ceiling, step = 1) => {
    if (setupState.progress < ceiling) {
      setupState.progress = Math.min(ceiling, setupState.progress + step);
    }
  };

  try {
    ensureDir(BASE_DIR);
    const uvCmd = await ensureUvBinary((line) => {
      setupState.lastLog = line.slice(0, 140);
    });
    setupState.progress = Math.max(setupState.progress, 24);

    const venvPython = path.join(AI_ENV_DIR, 'Scripts', 'python.exe');
    if (!fs.existsSync(venvPython)) {
      setupState.stage = '正在配置独立运行环境';
      await spawnPromise(
        uvCmd,
        ['venv', AI_ENV_DIR, '--python', '3.11', '--managed-python'],
        (line) => {
          setupState.lastLog = line.slice(0, 140);
          bumpProgress(42, 2);
        }
      );
    }
    setupState.progress = 44;

    setupState.stage = '正在下载 AI 分轨核心组件';
    let pkgTicks = 0;
    await spawnPromise(
      uvCmd,
      ['pip', 'install', '--python', venvPython, 'demucs', 'soundfile'],
      (line) => {
        setupState.lastLog = line.slice(0, 140);
        pkgTicks++;
        if (pkgTicks % 2 === 0) bumpProgress(83, 1);
      }
    );
    setupState.progress = 85;

    setupState.stage = '正在下载节奏分析组件';
    try {
      await spawnPromise(
        uvCmd,
        ['pip', 'install', '--python', venvPython, 'beat-this'],
        (line) => {
          setupState.lastLog = line.slice(0, 140);
          bumpProgress(97, 2);
        }
      );
    } catch {
      try {
        await spawnPromise(
          uvCmd,
          [
            'pip',
            'install',
            '--python',
            venvPython,
            'https://github.com/CPJKU/beat_this/archive/main.zip',
          ],
          (line) => {
            setupState.lastLog = line.slice(0, 140);
            bumpProgress(97, 2);
          }
        );
      } catch (e) {
        setupState.lastLog = String(e?.message || '').slice(0, 80);
      }
    }

    setupState.progress = 100;
    setupState.stage = '组件已就绪';
  } catch (err) {
    setupState.error = err?.message || '安装失败';
    setupState.stage = '安装失败';
  } finally {
    setupState.installing = false;
  }
}

async function prepareInputAudio(audioUrl, localPath, mode, durationSec, ffmpegFound, workDir) {
  let rawPath = '';
  if (localPath && fs.existsSync(localPath)) {
    rawPath = localPath;
  } else if (audioUrl && /^https?:\/\//i.test(audioUrl)) {
    const resp = await fetch(audioUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      redirect: 'follow',
    });
    if (!resp.ok) throw new Error(`Download failed: HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    rawPath = path.join(workDir, 'source.audio');
    fs.writeFileSync(rawPath, buf);
  } else {
    throw new Error('Missing audio source');
  }

  if (ffmpegFound) {
    const slicedPath = path.join(workDir, 'slice.wav');
    const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error'];
    let slicedOffsetSec = 0;
    if (mode === 'outro' && Number.isFinite(durationSec) && durationSec > 32) {
      slicedOffsetSec = Math.max(0, durationSec - 28);
      ffArgs.push('-ss', slicedOffsetSec.toFixed(2), '-i', rawPath, '-t', '28');
    } else if (mode === 'intro') {
      ffArgs.push('-i', rawPath, '-t', '26');
    } else {
      ffArgs.push('-i', rawPath);
    }
    ffArgs.push('-ac', '2', '-ar', '44100', slicedPath);
    await spawnPromise('ffmpeg', ffArgs);
    return { inputPath: slicedPath, slicedOffsetSec };
  }

  return { inputPath: rawPath, slicedOffsetSec: 0 };
}

function findSeparated4Stems(rootDir) {
  const stack = [rootDir];
  const found = { vocals: '', drums: '', bass: '', other: '' };
  while (stack.length > 0) {
    const cur = stack.pop();
    const items = fs.readdirSync(cur, { withFileTypes: true });
    for (const it of items) {
      const full = path.join(cur, it.name);
      if (it.isDirectory()) {
        stack.push(full);
      } else {
        const low = it.name.toLowerCase();
        if (low === 'vocals.wav') found.vocals = full;
        else if (low === 'drums.wav') found.drums = full;
        else if (low === 'bass.wav') found.bass = full;
        else if (low === 'other.wav') found.other = full;
      }
    }
  }
  return found;
}

export function registerAiStemRoutes(app, port) {
  app.get('/api/automix/ai-status', async (_req, res) => {
    const env = await detectEnvironment();
    res.json({
      ready: env.ready,
      hasDemucs: env.hasDemucs,
      hasBeatThis: env.hasBeatThis,
      engine: env.engine,
      model: env.model,
      pythonFound: env.pythonFound,
      pythonVersion: env.pythonVersion,
      uvReady: env.uvReady,
      ffmpegFound: env.ffmpegFound,
      cacheCount: env.cacheCount,
      cacheBytes: env.cacheBytes,
      installing: env.installing,
      progress: env.progress,
      stage: env.stage,
      lastLog: env.lastLog,
      error: env.error,
    });
  });

  app.post('/api/automix/ai-setup', async (_req, res) => {
    if (!setupState.installing) {
      runSetupAiEnv().catch(() => {});
    }
    res.json({ ok: true, installing: true });
  });

  app.post('/api/automix/clear-cache', (_req, res) => {
    try {
      if (fs.existsSync(STEMS_CACHE_DIR)) {
        fs.rmSync(STEMS_CACHE_DIR, { recursive: true, force: true });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || '清理失败' });
    }
  });

  app.get('/api/automix/stem-file', (req, res) => {
    const key = String(req.query.key || '').replace(/[^a-f0-9]/gi, '');
    const stemParam = String(req.query.stem || 'other').toLowerCase();
    const valid = new Set(['vocals', 'drums', 'bass', 'other']);
    const stemFile = valid.has(stemParam) ? `${stemParam}.wav` : 'other.wav';
    if (!key) return res.status(400).end();
    const filePath = path.join(STEMS_CACHE_DIR, key, stemFile);
    if (!fs.existsSync(filePath)) return res.status(404).end();

    const stat = fs.statSync(filePath);
    const total = stat.size;
    applyCorsHeaders(req, res);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'audio/wav');

    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = parseInt(m[1], 10);
        const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', end - start + 1);
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
    }
    res.setHeader('Content-Length', total);
    fs.createReadStream(filePath).pipe(res);
  });

  app.post('/api/automix/stems', async (req, res) => {
    const { trackId, audioUrl, localPath, mode = 'outro', durationSec = 0 } = req.body || {};
    if (!trackId) return res.status(400).json({ ok: false, error: 'Missing trackId' });

    const env = await detectEnvironment();
    if (!env.ready || !env.workerPython) {
      return res.json({ ok: false, ready: false, error: 'Ultra AI 引擎未安装' });
    }

    const key = crypto
      .createHash('sha1')
      .update(`4stem|${trackId}|${mode}`)
      .digest('hex')
      .slice(0, 16);

    const cacheTarget = path.join(STEMS_CACHE_DIR, key);
    const metaPath = path.join(cacheTarget, 'meta.json');
    const stemNames = ['vocals', 'drums', 'bass', 'other'];

    const buildPayload = (meta) => ({
      ok: true,
      ready: true,
      key,
      offsetSec: Number(meta.offsetSec || 0),
      bpm: Number(meta.bpm || 0),
      beats: Array.isArray(meta.beats) ? meta.beats : [],
      downbeats: Array.isArray(meta.downbeats) ? meta.downbeats : [],
      beatEngine: meta.beatEngine || 'none',
      vocalsUrl: appendSidecarToken(`http://127.0.0.1:${port}/api/automix/stem-file?key=${key}&stem=vocals`),
      drumsUrl: appendSidecarToken(`http://127.0.0.1:${port}/api/automix/stem-file?key=${key}&stem=drums`),
      bassUrl: appendSidecarToken(`http://127.0.0.1:${port}/api/automix/stem-file?key=${key}&stem=bass`),
      otherUrl: appendSidecarToken(`http://127.0.0.1:${port}/api/automix/stem-file?key=${key}&stem=other`),
    });

    if (stemNames.every((s) => fs.existsSync(path.join(cacheTarget, `${s}.wav`)))) {
      let meta = { offsetSec: 0, bpm: 0, beats: [], downbeats: [], beatEngine: 'none' };
      try {
        if (fs.existsSync(metaPath)) {
          meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) };
        }
      } catch {}
      return res.json(buildPayload(meta));
    }

    if (activeJobs.has(key)) {
      try {
        const result = await activeJobs.get(key);
        return res.json(result);
      } catch (err) {
        return res.json({ ok: false, ready: true, error: err?.message || '分轨失败' });
      }
    }

    const job = (async () => {
      ensureDir(BASE_DIR);
      fs.writeFileSync(WORKER_SCRIPT_PATH, WORKER_PYTHON_SOURCE, 'utf8');
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'melo-ultra-'));
      try {
        const { inputPath, slicedOffsetSec } = await prepareInputAudio(
          audioUrl,
          localPath,
          mode,
          Number(durationSec) || 0,
          env.ffmpegFound,
          workDir
        );

        const outDir = path.join(workDir, 'out');
        const beatJsonPath = path.join(workDir, 'beat.json');
        ensureDir(outDir);

        await spawnPromise(env.workerPython, [
          ...env.workerPrefixArgs,
          WORKER_SCRIPT_PATH,
          inputPath,
          outDir,
          beatJsonPath,
        ]);

        const stems = findSeparated4Stems(outDir);
        if (!stems.vocals || !stems.drums || !stems.bass || !stems.other) {
          throw new Error('htdemucs 未生成完整的 4 轨音频');
        }

        let beatMeta = { bpm: 0, beats: [], downbeats: [], beatEngine: 'none' };
        try {
          if (fs.existsSync(beatJsonPath)) {
            beatMeta = { ...beatMeta, ...JSON.parse(fs.readFileSync(beatJsonPath, 'utf8')) };
          }
        } catch {}

        // Shift beat timestamps by slicedOffsetSec so they align with full track timeline
        const shift = (arr) =>
          Array.isArray(arr) ? arr.map((t) => Number((Number(t) + slicedOffsetSec).toFixed(3))) : [];

        const finalMeta = {
          trackId,
          mode,
          offsetSec: slicedOffsetSec,
          bpm: Number(beatMeta.bpm || 0),
          beats: shift(beatMeta.beats),
          downbeats: shift(beatMeta.downbeats),
          beatEngine: beatMeta.beatEngine || 'none',
          createdAt: Date.now(),
        };

        ensureDir(cacheTarget);
        fs.copyFileSync(stems.vocals, path.join(cacheTarget, 'vocals.wav'));
        fs.copyFileSync(stems.drums, path.join(cacheTarget, 'drums.wav'));
        fs.copyFileSync(stems.bass, path.join(cacheTarget, 'bass.wav'));
        fs.copyFileSync(stems.other, path.join(cacheTarget, 'other.wav'));
        fs.writeFileSync(metaPath, JSON.stringify(finalMeta));
        pruneOldCache();
        return buildPayload(finalMeta);
      } finally {
        activeJobs.delete(key);
        try {
          fs.rmSync(workDir, { recursive: true, force: true });
        } catch {}
      }
    })();

    activeJobs.set(key, job);
    try {
      const result = await job;
      res.json(result);
    } catch (err) {
      res.json({ ok: false, ready: true, error: err?.message || '分轨失败' });
    }
  });
}
