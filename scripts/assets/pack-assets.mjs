#!/usr/bin/env node
/**
 * Deterministic character asset packer & verifier (runs on monk).
 *
 * Reads raw Blender / ComfyUI outputs from `assets/raw/<id>/`:
 *   - bust.glb (validated via assets/pipeline/blender/export_bust.py --validate-only)
 *   - <expression>.png for each canonical expression (neutral, confident, nervous, gloating, tilted)
 *   - optional Track 2 loops: <expression>.mp4 / <expression>.mov / <expression>.webm
 *
 * Produces packed static assets in `apps/web/public/assets/characters/<id>/`:
 *   - bust.glb
 *   - <expression>-64.webp  (<= 8 KB)
 *   - <expression>-256.webp (<= 25 KB)
 *   - <expression>-512.webp (<= 45 KB)
 *   - optional <expression>.webm (<= 250 KB) & <expression>.mp4 (<= 300 KB)
 *   - apps/web/public/assets/characters/manifest.json
 *
 * Usage:
 *   node scripts/assets/pack-assets.mjs [--id template] [--raw-dir assets/raw] [--out-dir apps/web/public/assets/characters]
 *   node scripts/assets/pack-assets.mjs --verify [--id template] [--out-dir apps/web/public/assets/characters]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const EXPRESSIONS = ['neutral', 'confident', 'nervous', 'gloating', 'tilted'];

export const STILL_SIZES = [
  { size: 64, maxBytes: 8 * 1024, quality: 82 },
  { size: 256, maxBytes: 25 * 1024, quality: 84 },
  { size: 512, maxBytes: 45 * 1024, quality: 84 },
];

export const LOOP_BUDGETS = {
  webmMaxBytes: 250 * 1024,
  mp4MaxBytes: 300 * 1024,
};

export const MAX_GLB_BYTES = 2 * 1024 * 1024;
const VALIDATOR_SCRIPT = path.join(REPO_ROOT, 'assets', 'pipeline', 'blender', 'export_bust.py');

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function runCommand(cmd, args) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function validateGlbFile(glbPath) {
  const out = runCommand('python3', [VALIDATOR_SCRIPT, '--validate-only', glbPath]);
  return JSON.parse(out);
}

export function probeImage(filePath) {
  const out = runCommand('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,codec_name',
    '-of', 'json',
    filePath,
  ]);
  const parsed = JSON.parse(out);
  const stream = parsed.streams?.[0];
  if (!stream) {
    throw new Error(`ffprobe found no video/image stream in ${filePath}`);
  }
  return {
    width: Number(stream.width),
    height: Number(stream.height),
    codec: String(stream.codec_name),
  };
}

function transcodeWebp(srcPng, destWebp, size, maxBytes, initialQuality) {
  const qualities = [initialQuality, 72, 60, 48, 36];
  for (const q of qualities) {
    runCommand('ffmpeg', [
      '-y',
      '-v', 'error',
      '-i', srcPng,
      '-vf', `scale=${size}:${size}:flags=lanczos`,
      '-c:v', 'libwebp',
      '-quality', String(q),
      '-compression_level', '6',
      destWebp,
    ]);
    const bytes = fs.statSync(destWebp).size;
    if (bytes <= maxBytes) {
      return { bytes, quality: q };
    }
  }
  const finalBytes = fs.statSync(destWebp).size;
  throw new Error(
    `Packed WebP ${destWebp} (${finalBytes} bytes) exceeds budget of ${maxBytes} bytes even at lowest quality`
  );
}

function transcodeLoop(srcVideo, destBase) {
  const webmPath = `${destBase}.webm`;
  const mp4Path = `${destBase}.mp4`;

  runCommand('ffmpeg', [
    '-y', '-v', 'error',
    '-i', srcVideo,
    '-an',
    '-vf', 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512,fps=24',
    '-c:v', 'libvpx-vp9',
    '-b:v', '420k',
    '-maxrate', '600k',
    '-bufsize', '840k',
    '-crf', '34',
    '-row-mt', '1',
    webmPath,
  ]);

  runCommand('ffmpeg', [
    '-y', '-v', 'error',
    '-i', srcVideo,
    '-an',
    '-vf', 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512,fps=24',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-profile:v', 'main',
    '-movflags', '+faststart',
    '-crf', '26',
    mp4Path,
  ]);

  const webmBytes = fs.statSync(webmPath).size;
  const mp4Bytes = fs.statSync(mp4Path).size;
  if (webmBytes > LOOP_BUDGETS.webmMaxBytes) {
    throw new Error(`Loop ${webmPath} (${webmBytes} bytes) exceeds budget ${LOOP_BUDGETS.webmMaxBytes}`);
  }
  if (mp4Bytes > LOOP_BUDGETS.mp4MaxBytes) {
    throw new Error(`Loop ${mp4Path} (${mp4Bytes} bytes) exceeds budget ${LOOP_BUDGETS.mp4MaxBytes}`);
  }
  return { webmPath, webmBytes, mp4Path, mp4Bytes };
}

function listCharacterIds(dir, filterId) {
  if (filterId) return [filterId];
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

export function packAssets({ rawDir, outDir, id = null }) {
  const absRaw = path.resolve(rawDir);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const ids = listCharacterIds(absRaw, id);
  if (ids.length === 0) {
    throw new Error(`No character directories found in ${absRaw}`);
  }

  // Merge into existing manifest if packing a single character
  const manifestPath = path.join(absOut, 'manifest.json');
  const manifest =
    id && fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : { version: 1, expressions: EXPRESSIONS, characters: {} };

  for (const charId of ids) {
    const srcDir = path.join(absRaw, charId);
    if (!fs.existsSync(srcDir)) {
      throw new Error(`Raw character directory not found: ${srcDir}`);
    }

    const destDir = path.join(absOut, charId);
    fs.mkdirSync(destDir, { recursive: true });

    const entry = {
      id: charId,
      model3d: null,
      expressions: {},
    };

    // 1. Validate & copy bust.glb (required for Track 1)
    const srcGlb = path.join(srcDir, 'bust.glb');
    if (!fs.existsSync(srcGlb)) {
      throw new Error(`Missing required bust.glb in ${srcDir}`);
    }
    const glbMeta = validateGlbFile(srcGlb);
    const destGlb = path.join(destDir, 'bust.glb');
    fs.copyFileSync(srcGlb, destGlb);
    entry.model3d = {
      file: `${charId}/bust.glb`,
      bytes: fs.statSync(destGlb).size,
      sha256: sha256File(destGlb),
      triangles: glbMeta.triangles,
      morphTargets: glbMeta.morphTargets,
      dracoCompressed: glbMeta.dracoCompressed,
    };

    // 2. Pack 5 canonical expressions -> 64, 256, 512 .webp (+ optional Track 2 loops)
    for (const expr of EXPRESSIONS) {
      const srcPng = path.join(srcDir, `${expr}.png`);
      if (!fs.existsSync(srcPng)) {
        throw new Error(`Missing expression render ${srcPng}`);
      }

      const exprRecord = {};
      for (const { size, maxBytes, quality } of STILL_SIZES) {
        const fileName = `${expr}-${size}.webp`;
        const destWebp = path.join(destDir, fileName);
        const { bytes } = transcodeWebp(srcPng, destWebp, size, maxBytes, quality);
        exprRecord[`still${size}`] = {
          file: `${charId}/${fileName}`,
          width: size,
          height: size,
          bytes,
          sha256: sha256File(destWebp),
        };
      }

      // Optional Track 2 raw video loop (e.g. from ComfyUI Wan 2.2)
      const rawLoopCandidates = [`${expr}.mp4`, `${expr}.mov`, `${expr}.webm`]
        .map((f) => path.join(srcDir, f))
        .find((p) => fs.existsSync(p));

      if (rawLoopCandidates) {
        const loop = transcodeLoop(rawLoopCandidates, path.join(destDir, expr));
        exprRecord.loopWebm = {
          file: `${charId}/${expr}.webm`,
          bytes: loop.webmBytes,
          sha256: sha256File(loop.webmPath),
        };
        exprRecord.loopMp4 = {
          file: `${charId}/${expr}.mp4`,
          bytes: loop.mp4Bytes,
          sha256: sha256File(loop.mp4Path),
        };
      }

      entry.expressions[expr] = exprRecord;
    }

    manifest.characters[charId] = entry;
  }

  // Deterministic sorted keys for clean git diffs
  const sortedChars = {};
  for (const key of Object.keys(manifest.characters).sort()) {
    sortedChars[key] = manifest.characters[key];
  }
  manifest.characters = sortedChars;

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifestPath, manifest };
}

export function verifyPackedAssets({ outDir, id = null }) {
  const absOut = path.resolve(outDir);
  const manifestPath = path.join(absOut, 'manifest.json');
  const errors = [];

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found at ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const charIds = id ? [id] : Object.keys(manifest.characters || {});
  if (charIds.length === 0) {
    throw new Error('manifest.json contains no characters');
  }

  for (const charId of charIds) {
    const entry = manifest.characters?.[charId];
    if (!entry) {
      errors.push(`Character '${charId}' missing from manifest.json`);
      continue;
    }

    // Verify bust.glb
    if (!entry.model3d?.file) {
      errors.push(`${charId}: missing model3d entry`);
    } else {
      const glbPath = path.join(absOut, entry.model3d.file);
      if (!fs.existsSync(glbPath)) {
        errors.push(`${charId}: missing file ${glbPath}`);
      } else {
        const actualBytes = fs.statSync(glbPath).size;
        if (actualBytes > MAX_GLB_BYTES) {
          errors.push(`${charId}: bust.glb (${actualBytes} B) exceeds ${MAX_GLB_BYTES} B`);
        }
        const actualHash = sha256File(glbPath);
        if (actualHash !== entry.model3d.sha256) {
          errors.push(`${charId}: bust.glb sha256 mismatch`);
        }
        try {
          validateGlbFile(glbPath);
        } catch (err) {
          errors.push(`${charId}: ${err.message}`);
        }
      }
    }

    // Verify all 5 canonical expressions & still sizes
    for (const expr of EXPRESSIONS) {
      const exprData = entry.expressions?.[expr];
      if (!exprData) {
        errors.push(`${charId}: missing expression '${expr}'`);
        continue;
      }

      for (const { size, maxBytes } of STILL_SIZES) {
        const key = `still${size}`;
        const rec = exprData[key];
        if (!rec?.file) {
          errors.push(`${charId}/${expr}: missing ${key}`);
          continue;
        }
        const imgPath = path.join(absOut, rec.file);
        if (!fs.existsSync(imgPath)) {
          errors.push(`${charId}/${expr}: missing file ${imgPath}`);
          continue;
        }
        const actualBytes = fs.statSync(imgPath).size;
        if (actualBytes > maxBytes) {
          errors.push(`${charId}/${expr}: ${rec.file} (${actualBytes} B) exceeds ${maxBytes} B`);
        }
        if (sha256File(imgPath) !== rec.sha256) {
          errors.push(`${charId}/${expr}: ${rec.file} sha256 mismatch`);
        }
        try {
          const info = probeImage(imgPath);
          if (info.width !== size || info.height !== size) {
            errors.push(`${charId}/${expr}: ${rec.file} is ${info.width}x${info.height}, expected ${size}x${size}`);
          }
          if (info.codec !== 'webp') {
            errors.push(`${charId}/${expr}: ${rec.file} codec is ${info.codec}, expected webp`);
          }
        } catch (err) {
          errors.push(`${charId}/${expr}: ffprobe failed for ${rec.file}: ${err.message}`);
        }
      }

      // Optional loops if declared
      for (const [k, maxBytes] of [
        ['loopWebm', LOOP_BUDGETS.webmMaxBytes],
        ['loopMp4', LOOP_BUDGETS.mp4MaxBytes],
      ]) {
        const rec = exprData[k];
        if (!rec) continue;
        const loopPath = path.join(absOut, rec.file);
        if (!fs.existsSync(loopPath)) {
          errors.push(`${charId}/${expr}: missing loop ${loopPath}`);
          continue;
        }
        const actualBytes = fs.statSync(loopPath).size;
        if (actualBytes > maxBytes) {
          errors.push(`${charId}/${expr}: ${rec.file} (${actualBytes} B) exceeds ${maxBytes} B`);
        }
        if (sha256File(loopPath) !== rec.sha256) {
          errors.push(`${charId}/${expr}: ${rec.file} sha256 mismatch`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Asset verification failed:\n  - ${errors.join('\n  - ')}`);
  }

  return { verifiedCharacters: charIds, manifestPath };
}

function parseCli(argv) {
  const opts = {
    verify: false,
    id: null,
    rawDir: path.join(REPO_ROOT, 'assets', 'raw'),
    outDir: path.join(REPO_ROOT, 'apps', 'web', 'public', 'assets', 'characters'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--id') {
      opts.id = argv[++i];
    } else if (arg === '--raw-dir') {
      opts.rawDir = argv[++i];
    } else if (arg === '--out-dir') {
      opts.outDir = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const opts = parseCli(process.argv.slice(2));
    if (opts.verify) {
      const res = verifyPackedAssets(opts);
      console.log(`[pack-assets] VERIFIED (${res.verifiedCharacters.join(', ')}) -> ${res.manifestPath}`);
    } else {
      const res = packAssets(opts);
      const chars = Object.keys(res.manifest.characters).join(', ');
      console.log(`[pack-assets] PACKED (${chars}) -> ${res.manifestPath}`);
      verifyPackedAssets(opts);
      console.log(`[pack-assets] VERIFIED OK`);
    }
  } catch (err) {
    console.error(`[pack-assets] ERROR: ${err.message}`);
    process.exit(1);
  }
}
