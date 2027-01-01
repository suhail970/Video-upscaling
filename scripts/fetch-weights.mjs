import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEIGHTS_DIR = path.join(ROOT, 'src', 'weights');
const IMG_DIR = path.join(ROOT, 'src', 'img');
const LIB_DIR = path.join(ROOT, 'src', 'lib');

const VERIFY_ONLY = process.argv.includes('--verify');

const WEBSR_SOURCES = [
  'https://cdn.jsdelivr.net/gh/sb2702/websr@v0.1.0',
  'https://huggingface.co/katana-video/websr/resolve/main',
  'https://raw.githubusercontent.com/sb2702/websr/main',
];

const WEIGHTS = [
  { path: 'weights/websr/cnn-xs.bin', dest: 'websr/cnn-xs.bin', sha256: '90eaa49bf7b4f41376f9830775d7ba5846e03d9ae21f7d2c5ac180a84de12ff0' },
  { path: 'weights/websr/cnn-s.bin', dest: 'websr/cnn-s.bin', sha256: '3292fbd7ab62c862bd44e59b3aa3e69bed51f6d90441f5d8c904c400c7842b00' },
  { path: 'weights/websr/cnn-m.bin', dest: 'websr/cnn-m.bin', sha256: 'f5d1c334dd486640c562fc6390cb89a6258f1c057d58fd8d56c36d18ac1c3cf1' },
  { path: 'weights/websr/cnn-l.bin', dest: 'websr/cnn-l.bin', sha256: 'a809e0b639a7a3ede91c288d9fbf608b73c979802eae7b144ae9305551b5cd07' },
  { path: 'weights/websr/gan-s.bin', dest: 'websr/gan-s.bin', sha256: '94982de53a6e958fa85922ff68e63c47e57a40d9ebf383abaeb1740d4a7090f1' },
  { path: 'weights/websr/gan-m.bin', dest: 'websr/gan-m.bin', sha256: '5cf3548391bac234df20a5fe130d27295c48c982c5b910a12eba2a0d42ffb865' },
  { path: 'weights/realesrgan/x4v3.bin', dest: 'realesrgan/x4v3.bin', sha256: 'adf05e65b2988f92d16fe988a05b450fab098261dae62e9f50fb3da6e35969cf' },
  ...['s', 'm', 'l'].flatMap((size) =>
    ['an', 'rl', '3d'].map((style) => ({
      path: `weights/anime4k/cnn-2x-${size}-${style}.json`,
      dest: `anime4k/cnn-2x-${size}-${style}.json`,
    }))
  ),
  ...['s', 'm', 'l'].map((size) => ({
    path: `weights/anime4k/cnn-restore-${size}-an.json`,
    dest: `anime4k/cnn-restore-${size}-an.json`,
  })),
];

const UPSTREAM_ASSETS = [
  { url: 'https://raw.githubusercontent.com/sb2702/free-ai-video-upscaler/main/src/lib/image-compare-viewer.min.js', dest: path.join(LIB_DIR, 'image-compare-viewer.min.js') },
  { url: 'https://raw.githubusercontent.com/sb2702/free-ai-video-upscaler/main/src/lib/image-compare-viewer.min.css', dest: path.join(LIB_DIR, 'image-compare-viewer.min.css') },
  ...['chrome.svg', 'edge.svg', 'download-icon.svg', 'folder.svg', 'full-screen.svg', 'play.svg', 'refresh.svg', 'logo.svg'].map((name) => ({
    url: `https://raw.githubusercontent.com/sb2702/free-ai-video-upscaler/main/src/img/${name}`,
    dest: path.join(IMG_DIR, name),
  })),
];

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fetchWithFallback(urls) {
  let lastErr;
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'local-free-ai-video-upscaler' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function main() {
  let ok = 0;
  let failed = 0;

  for (const w of WEIGHTS) {
    const outPath = path.join(WEIGHTS_DIR, w.dest);
    if (fs.existsSync(outPath)) {
      const buf = fs.readFileSync(outPath);
      if (w.sha256) {
        const actual = sha256Buffer(buf);
        if (actual !== w.sha256) {
          console.error(`SHA mismatch for ${w.dest}: expected ${w.sha256}, got ${actual}`);
          if (VERIFY_ONLY) { failed++; continue; }
        } else {
          console.log(`[OK] ${w.dest} (${(buf.length / 1024).toFixed(1)} KB, sha256 verified)`);
          ok++;
          continue;
        }
      } else if (buf.length > 100) {
        console.log(`[OK] ${w.dest} (${(buf.length / 1024).toFixed(1)} KB)`);
        ok++;
        continue;
      }
    }

    if (VERIFY_ONLY) {
      console.error(`[MISSING] ${w.dest}`);
      failed++;
      continue;
    }

    console.log(`[FETCH] ${w.dest} ...`);
    const buf = await fetchWithFallback(WEBSR_SOURCES.map((base) => `${base}/${w.path}`));
    if (w.sha256) {
      const actual = sha256Buffer(buf);
      if (actual !== w.sha256) {
        throw new Error(`Downloaded ${w.dest} failed sha256 check! expected ${w.sha256}, got ${actual}`);
      }
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    console.log(`[SAVED] ${w.dest} (${(buf.length / 1024).toFixed(1)} KB)${w.sha256 ? ' sha256 OK' : ''}`);
    ok++;
  }

  for (const asset of UPSTREAM_ASSETS) {
    if (fs.existsSync(asset.dest) && fs.statSync(asset.dest).size > 0) {
      ok++;
      continue;
    }
    if (VERIFY_ONLY) {
      console.error(`[MISSING] ${path.relative(ROOT, asset.dest)}`);
      failed++;
      continue;
    }
    console.log(`[FETCH] ${path.relative(ROOT, asset.dest)} ...`);
    const buf = await fetchWithFallback([asset.url]);
    fs.mkdirSync(path.dirname(asset.dest), { recursive: true });
    fs.writeFileSync(asset.dest, buf);
    ok++;
  }

  console.log(`\nDone: ${ok} ok, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

