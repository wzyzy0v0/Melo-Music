import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sidecarDir = path.join(rootDir, 'sidecar');
const outDir = path.join(rootDir, 'sidecar-dist');
const outFile = path.join(outDir, 'index.cjs');
const securityOutFile = path.join(outDir, 'security.mjs');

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

// Derive the static module list from sidecar/netease.mjs so newly added API calls
// can never be silently omitted from the production bundle.
const neteaseSource = fs.readFileSync(path.join(sidecarDir, 'netease.mjs'), 'utf-8');
const NETEASE_MODULES = [
  ...new Set(
    Array.from(neteaseSource.matchAll(/\bcallApi\(\s*['"]([a-z0-9_]+)['"]/gi), (match) => match[1])
  ),
];

if (NETEASE_MODULES.length === 0) {
  throw new Error('No NetEase API modules were found in sidecar/netease.mjs');
}

const ncmPkgDir = path.join(sidecarDir, 'node_modules', '@neteasecloudmusicapienhanced', 'api');
if (!fs.existsSync(ncmPkgDir)) {
  throw new Error(
    `Missing sidecar dependencies at ${ncmPkgDir}. Run: pnpm --dir sidecar install --ignore-workspace --frozen-lockfile`
  );
}

const staticNeteasePlugin = {
  name: 'static-netease-api',
  setup(build) {
    // Strip unused heavy dependencies pulled in transitively by song_url_v1 / request.js
    build.onResolve({ filter: /^@neteasecloudmusicapienhanced\/unblockmusic-utils$/ }, () => ({
      path: 'stub:unblockmusic-utils',
      namespace: 'melo-stub',
    }));
    build.onResolve({ filter: /^(dotenv|@dotenvx\/dotenvx)$/ }, () => ({
      path: 'stub:dotenv',
      namespace: 'melo-stub',
    }));
    build.onResolve({ filter: /^pac-proxy-agent$/ }, () => ({
      path: 'stub:pac-proxy-agent',
      namespace: 'melo-stub',
    }));
    build.onLoad({ filter: /^stub:unblockmusic-utils$/, namespace: 'melo-stub' }, () => ({
      contents: `module.exports = { matchID: async () => ({ data: {} }) };`,
      loader: 'js',
    }));
    build.onLoad({ filter: /^stub:dotenv$/, namespace: 'melo-stub' }, () => ({
      contents: `module.exports = { config: () => ({ parsed: {} }), parse: () => ({}) };`,
      loader: 'js',
    }));
    build.onLoad({ filter: /^stub:pac-proxy-agent$/, namespace: 'melo-stub' }, () => ({
      contents: `module.exports = { PacProxyAgent: class PacProxyAgent {} };`,
      loader: 'js',
    }));

    build.onResolve({ filter: /^@neteasecloudmusicapienhanced\/api$/ }, () => ({
      path: 'virtual:netease-api-static',
      namespace: 'melo-virtual',
    }));

    build.onLoad({ filter: /^virtual:netease-api-static$/, namespace: 'melo-virtual' }, () => {
      const lines = [
        `const fs = require('node:fs');`,
        `const path = require('node:path');`,
        `const tmpPath = require('node:os').tmpdir();`,
        `let _cookieToJson = null;`,
        `let _requestModule = null;`,
        `let _anonReady = false;`,
        `function ensureReady() {`,
        `  if (!_anonReady) {`,
        `    _anonReady = true;`,
        `    const p = path.resolve(tmpPath, 'anonymous_token');`,
        `    if (!fs.existsSync(p)) { try { fs.writeFileSync(p, '', 'utf-8'); } catch {} }`,
        `  }`,
        `  if (!_cookieToJson) _cookieToJson = require(${JSON.stringify(path.join(ncmPkgDir, 'util', 'index.js'))}).cookieToJson;`,
        `  if (!_requestModule) _requestModule = require(${JSON.stringify(path.join(ncmPkgDir, 'util', 'request.js'))});`,
        `}`,
        `const api = {};`,
      ];

      for (const fn of NETEASE_MODULES) {
        const modPath = path.join(ncmPkgDir, 'module', `${fn}.js`);
        if (!fs.existsSync(modPath)) {
          throw new Error(`NetEase module not found: ${modPath}`);
        }
        lines.push(
          `{ let _mod = null; api[${JSON.stringify(fn)}] = function(data = {}) { ensureReady(); if (!_mod) _mod = require(${JSON.stringify(modPath)}); const cookie = typeof data.cookie === 'string' ? _cookieToJson(data.cookie) : data.cookie; return _mod({ ...data, cookie }, _requestModule); }; }`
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
  // lx-engine uses __filename at runtime in CJS; this replaces the ESM-only fallback.
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(outFile).href) },
  nodePaths: [path.join(sidecarDir, 'node_modules')],
  plugins: [staticNeteasePlugin],
  logLevel: 'info',
});

// The isolated LX worker imports the SSRF guard in a separate Node process.
// Emit it next to index.cjs so packaged installs do not depend on source files.
await esbuild.build({
  entryPoints: [path.join(sidecarDir, 'security.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: securityOutFile,
  minify: true,
  sourcemap: false,
  logLevel: 'info',
});

const stat = fs.statSync(outFile);
console.log(
  `[Sidecar Bundle] Built ${outFile} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`
);
console.log(
  `[Sidecar Bundle] Built ${securityOutFile} (${(fs.statSync(securityOutFile).size / 1024).toFixed(1)} KB)`
);
