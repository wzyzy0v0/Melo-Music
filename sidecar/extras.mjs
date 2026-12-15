import { execFile } from 'node:child_process';
import { getSanitizedChildEnv } from './paths.mjs';

function runFpcalc(filePath) {
  return new Promise((resolve) => {
    execFile(
      'fpcalc',
      ['-json', filePath],
      { windowsHide: true, timeout: 15000, env: getSanitizedChildEnv() },
      (err, stdout) => {
      if (err || !stdout) return resolve(null);
      try {
        const parsed = JSON.parse(stdout);
        if (parsed?.fingerprint && parsed?.duration) {
          return resolve({ duration: Math.round(parsed.duration), fingerprint: parsed.fingerprint });
        }
      } catch {}
      resolve(null);
    });
  });
}

export function registerExtrasRoutes(app) {
  // 1. Open ListenBrainz scrobbling proxy (avoids browser CORS)
  app.post('/api/listenbrainz/submit', async (req, res) => {
    const { token, listenType = 'playing_now', artist, track, album, durationMs } = req.body || {};
    if (!token || !artist || !track) {
      return res.status(400).json({ ok: false, error: 'Missing required fields' });
    }
    const payload = {
      listen_type: listenType === 'single' ? 'single' : 'playing_now',
      payload: [
        {
          ...(listenType === 'single' ? { listened_at: Math.floor(Date.now() / 1000) } : {}),
          track_metadata: {
            artist_name: String(artist),
            track_name: String(track),
            ...(album ? { release_name: String(album) } : {}),
            ...(durationMs > 0 ? { additional_info: { duration_ms: Math.round(durationMs) } } : {}),
          },
        },
      ],
    };
    try {
      const upstream = await fetch('https://api.listenbrainz.org/1/submit-listens', {
        method: 'POST',
        headers: {
          Authorization: `Token ${String(token).trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!upstream.ok) {
        const txt = await upstream.text().catch(() => '');
        return res.status(upstream.status).json({ ok: false, error: txt || `HTTP ${upstream.status}` });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ ok: false, error: err?.message || '足迹提交失败' });
    }
  });

  // 2. AI Natural-Language Library Playlist Builder (OpenAI-compatible endpoint)
  app.post('/api/ai/build-playlist', async (req, res) => {
    const { baseUrl, apiKey, model = 'gpt-4o-mini', prompt, catalog = [], limit = 20 } = req.body || {};
    if (!apiKey || !prompt || !Array.isArray(catalog) || catalog.length === 0) {
      return res.status(400).json({ ok: false, error: '请填写 API Key、选歌描述并确保曲库非空' });
    }
    const cleanBase = String(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const sampleCatalog = catalog.slice(0, 260).map((t, i) => `${i}|${t.title} - ${t.artist} (${t.album || ''})`).join('\n');

    try {
      const upstream = await fetch(`${cleanBase}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${String(apiKey).trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          messages: [
            {
              role: 'system',
              content:
                '你是音乐策展助手。只能从用户提供的曲库编号列表里挑选最符合要求的歌曲。只返回纯 JSON 对象：{"name":"歌单名称","indices":[0,3,5]}，不要输出任何额外解释。',
            },
            {
              role: 'user',
              content: `需求：${prompt}\n数量上限：${Math.min(40, Math.max(5, Number(limit) || 20))}\n曲库列表：\n${sampleCatalog}`,
            },
          ],
        }),
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return res.status(upstream.status).json({
          ok: false,
          error: data?.error?.message || `接口请求失败: HTTP ${upstream.status}`,
        });
      }
      const content = String(data?.choices?.[0]?.message?.content || '');
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return res.status(502).json({ ok: false, error: '模型返回格式无法解析' });
      }
      const parsed = JSON.parse(jsonMatch[0]);
      const indices = Array.isArray(parsed.indices)
        ? parsed.indices.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n < catalog.length)
        : [];
      const trackIds = Array.from(new Set(indices.map((i) => catalog[i].id)));
      res.json({
        ok: true,
        name: String(parsed.name || `智能歌单 · ${String(prompt).slice(0, 12)}`),
        trackIds,
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: err?.message || '智能建单请求失败' });
    }
  });

  // 3. Audio Fingerprint Identification (Chromaprint fpcalc + AcoustID when available)
  app.post('/api/fingerprint/identify', async (req, res) => {
    const { localPath, acoustIdKey } = req.body || {};
    if (!localPath) {
      return res.status(400).json({ ok: false, error: '缺少本地文件路径' });
    }
    const fp = await runFpcalc(String(localPath));
    if (!fp) {
      return res.json({
        ok: false,
        fpcalcMissing: true,
        error: '未检测到本机 fpcalc 工具，已自动回退到多源元信息匹配',
      });
    }
    const clientKey = String(acoustIdKey || '8XaBELgH').trim();
    try {
      const qs = new URLSearchParams({
        client: clientKey,
        meta: 'recordings+releasegroups+compress',
        duration: String(fp.duration),
        fingerprint: fp.fingerprint,
      });
      const upstream = await fetch(`https://api.acoustid.org/v2/lookup?${qs.toString()}`);
      const data = await upstream.json().catch(() => ({}));
      const top = data?.results?.[0]?.recordings?.[0];
      if (!top) {
        return res.json({ ok: false, error: '声纹库暂未命中该音频' });
      }
      const artist = (top.artists || []).map((a) => a.name).filter(Boolean).join(' / ');
      const album = top.releasegroups?.[0]?.title || '';
      res.json({
        ok: true,
        title: top.title || '',
        artist,
        album,
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: err?.message || '指纹识别请求失败' });
    }
  });
}
