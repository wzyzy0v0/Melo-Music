import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sidecarDir = path.join(rootDir, 'sidecar');
const outDir = path.join(rootDir, 'sidecar-dist');
const outFile = path.join(outDir, 'index.cjs');

// Reuse esbuild bundled inside root node_modules (installed via Vite)
const require = createRequire(import.meta.url);
let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  // pnpm stores esbuild under node_modules/.pnpm; resolve via vite
  const vitePath = require.resolve('vite', { paths: [rootDir] });
  esbuild = createRequire(vitePath)('esbuild');
}

// Exact NetEase API modules used by sidecar/netease.mjs (static require eliminates fs.readdirSync)
const NETEASE_MODULES = [
  'login_status',
  'login_qr_key',
  'login_qr_create',
  'login_qr_check',
  'logout',
  'recommend_songs',
  'personalized',
  'user_playlist',
  'playlist_detail',
  'playlist_track_all',
  'cloudsearch',
  'song_url_v1',
  'song_music_detail',
  'lyric_new',
  'artists',
  'artist_album',
  'album',
  'toplist',
  'personal_fm',
  'likelist',
  'like',
  'playlist_tracks',
  'playmode_intelligence_list',
  'simi_song',
];

const ncmPkgDir = path.join(sidecarDir, 'node_modules', '@neteasecloudmusicapienhanced', 'api');
if (!fs.existsSync(ncmPkgDir)) {
  throw new Error(
    `Missing sidecar dependencies at ${ncmPkgDir}. Run: pnpm --dir sidecar install --ignore-workspace --frozen-lockfile`
  );
}

const staticNeteasePlugin = {
  name: 'static-netease-api',
  setup(build) {
    build.onResolve({ filter: /^@neteasecloudmusicapienhanced\/api$/ }, () => ({
      path: 'virtual:netease-api-static',
      namespace: 'melo-virtual',
    }));

    build.onLoad({ filter: /^virtual:netease-api-static$/, namespace: 'melo-virtual' }, () => {
      const lines = [
        `const fs = require('node:fs');`,
        `const path = require('node:path');`,
        `const tmpPath = require('node:os').tmpdir();`,
        `const { cookieToJson } = require(${JSON.stringify(path.join(ncmPkgDir, 'util', 'index.js'))});`,
        `const anonymousTokenPath = path.resolve(tmpPath, 'anonymous_token');`,
        `if (!fs.existsSync(anonymousTokenPath)) { fs.writeFileSync(anonymousTokenPath, '', 'utf-8'); }`,
        `const requestModule = require(${JSON.stringify(path.join(ncmPkgDir, 'util', 'request.js'))});`,
        `const api = {};`,
      ];

      for (const fn of NETEASE_MODULES) {
        const modPath = path.join(ncmPkgDir, 'module', `${fn}.js`);
        if (!fs.existsSync(modPath)) {
          throw new Error(`NetEase module not found: ${modPath}`);
        }
        lines.push(
          `{ const mod = require(${JSON.stringify(modPath)}); api[${JSON.stringify(fn)}] = function(data = {}) { const cookie = typeof data.cookie === 'string' ? cookieToJson(data.cookie) : data.cookie; return mod({ ...data, cookie }, requestModule); }; }`
        );
      }

      lines.push(`module.exports = api;`);
      return {
        contents: lines.join('\n'),
        resolveDir: ncmPkgDir,
        loader: 'js',
      };
    });

    // Inline china_ip_ranges.txt so index.cjs needs zero external data files
    const chinaIpPath = path.join(ncmPkgDir, 'data', 'china_ip_ranges.txt');
    const chinaIpText = fs.existsSync(chinaIpPath)
      ? fs.readFileSync(chinaIpPath, 'utf-8')
      : '';
    build.onLoad({ filter: /@neteasecloudmusicapienhanced[\\/]api[\\/]util[\\/]index\.js$/ }, (args) => {
      let src = fs.readFileSync(args.path, 'utf-8');
      src = src.replace(
        /fs\.readFileSync\(\s*filePath\s*,\s*['"]utf-?8['"]\s*\)/,
        JSON.stringify(chinaIpText)
      );
      return { contents: src, loader: 'js' };
    });

    // Neutralize jsdom's optional sync-XHR worker resolve so single-file CJS runs cleanly
    build.onLoad({ filter: /jsdom[\\/]lib[\\/]jsdom[\\/]living[\\/]xhr[\\/]XMLHttpRequest-impl\.js$/ }, (args) => {
      let src = fs.readFileSync(args.path, 'utf-8');
      src = src.replace(
        /require\.resolve\s*\?\s*require\.resolve\(["']\.\/xhr-sync-worker\.js["']\)\s*:\s*null/,
        'null'
      );
      return { contents: src, loader: 'js' };
    });
  },
};

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(sidecarDir, 'server.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: outFile,
  minify: true,
  sourcemap: false,
  nodePaths: [path.join(sidecarDir, 'node_modules')],
  plugins: [staticNeteasePlugin],
  logLevel: 'info',
});

const stat = fs.statSync(outFile);
console.log(
  `[Sidecar Bundle] Built ${outFile} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`
);
