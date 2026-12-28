import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EXPRESSIONS,
  packAssets,
  validateGlbFile,
  verifyPackedAssets,
} from './pack-assets.mjs';
import { resolveWorkflowTemplate } from './run-comfy-batch.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const VALIDATOR = path.join(REPO_ROOT, 'assets', 'pipeline', 'blender', 'export_bust.py');
const PACKED_CAST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'public', 'assets', 'characters');
const CAST_IDS = ['bear', 'bull', 'dealer', 'rookie', 'whale'];
const SAMPLE_GLB = path.join(PACKED_CAST_DIR, 'dealer', 'bust.glb');

/**
 * Helper: clone a valid GLB and mutate its JSON chunk (e.g., drop a morph target)
 * while keeping a valid binary glTF 2.0 header and chunk alignment.
 */
function writeMutatedGlb(srcPath, destPath, mutateJson) {
  const buf = fs.readFileSync(srcPath);
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  assert.equal(magic, 0x46546c67);
  assert.equal(version, 2);

  const jsonChunkLen = buf.readUInt32LE(12);
  const jsonChunkType = buf.readUInt32LE(16);
  assert.equal(jsonChunkType, 0x4e4f534a);

  const jsonObj = JSON.parse(buf.subarray(20, 20 + jsonChunkLen).toString('utf8'));
  mutateJson(jsonObj);

  let newJsonBytes = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const pad = (4 - (newJsonBytes.length % 4)) % 4;
  if (pad > 0) {
    newJsonBytes = Buffer.concat([newJsonBytes, Buffer.alloc(pad, 0x20)]);
  }

  const tail = buf.subarray(20 + jsonChunkLen);
  const totalLen = 12 + 8 + newJsonBytes.length + tail.length;

  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  header.writeUInt32LE(newJsonBytes.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);

  fs.writeFileSync(destPath, Buffer.concat([header, newJsonBytes, tail]));
}

test('validate_glb passes on all 5 packed cast bust.glb files', () => {
  for (const cid of CAST_IDS) {
    const glbPath = path.join(PACKED_CAST_DIR, cid, 'bust.glb');
    assert.ok(fs.existsSync(glbPath), `Expected ${glbPath} to exist`);
    const summary = validateGlbFile(glbPath);
    assert.ok(summary.triangles > 0 && summary.triangles <= 15000);
    assert.ok(summary.bytes > 0 && summary.bytes <= 2 * 1024 * 1024);
    assert.deepEqual(summary.morphTargets, [
      'confident',
      'gloating',
      'mouthOpen',
      'nervous',
      'tilted',
    ]);
  }
});

test('validate_glb fails loudly when a required morph target is missing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bust-glb-test-'));
  try {
    const brokenGlb = path.join(tmpDir, 'missing_morph.glb');
    writeMutatedGlb(SAMPLE_GLB, brokenGlb, (gltf) => {
      for (const mesh of gltf.meshes) {
        if (mesh.extras?.targetNames) {
          mesh.extras.targetNames = mesh.extras.targetNames.filter((n) => n !== 'tilted');
        }
      }
    });

    assert.throws(
      () => execFileSync('python3', [VALIDATOR, '--validate-only', brokenGlb], { stdio: 'pipe' }),
      (err) => {
        const stderr = err.stderr?.toString('utf8') || '';
        assert.match(stderr, /Missing required morph targets.*tilted/);
        return true;
      }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validate_glb fails loudly when triangle or byte budget is exceeded', () => {
  assert.throws(
    () =>
      execFileSync(
        'python3',
        [VALIDATOR, '--validate-only', SAMPLE_GLB, '--max-triangles', '100'],
        { stdio: 'pipe' }
      ),
    (err) => {
      assert.match(err.stderr?.toString('utf8') || '', /Triangle count .* exceeds budget of 100/);
      return true;
    }
  );

  assert.throws(
    () =>
      execFileSync(
        'python3',
        [VALIDATOR, '--validate-only', SAMPLE_GLB, '--max-bytes', '1024'],
        { stdio: 'pipe' }
      ),
    (err) => {
      assert.match(err.stderr?.toString('utf8') || '', /GLB size .* exceeds budget of 1024/);
      return true;
    }
  );
});

test('verifyPackedAssets passes on all 5 cast characters in apps/web/public/assets/characters', () => {
  const res = verifyPackedAssets({ outDir: PACKED_CAST_DIR });
  assert.deepEqual(res.verifiedCharacters, CAST_IDS);
});

test('packAssets + verifyPackedAssets packs cleanly and detects missing or tampered files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bust-pack-test-'));
  const rawDir = path.join(tmpDir, 'raw');
  const outDir = path.join(tmpDir, 'out');
  const rawChar = path.join(rawDir, 'sample');
  fs.mkdirSync(rawChar, { recursive: true });

  try {
    fs.copyFileSync(SAMPLE_GLB, path.join(rawChar, 'bust.glb'));
    // Generate minimal valid 512x512 PNGs via ffmpeg for each expression
    for (const expr of EXPRESSIONS) {
      execFileSync(
        'ffmpeg',
        ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=#1e293b:s=512x512', '-frames:v', '1', path.join(rawChar, `${expr}.png`)],
        { stdio: 'pipe' }
      );
    }

    const packed = packAssets({ rawDir, outDir, id: 'sample' });
    assert.ok(fs.existsSync(packed.manifestPath));

    const verified = verifyPackedAssets({ outDir, id: 'sample' });
    assert.deepEqual(verified.verifiedCharacters, ['sample']);

    // Tamper with a file -> sha256 mismatch must fail loudly
    const targetWebp = path.join(outDir, 'sample', 'neutral-64.webp');
    fs.appendFileSync(targetWebp, Buffer.from([0x00]));
    assert.throws(
      () => verifyPackedAssets({ outDir, id: 'sample' }),
      /sha256 mismatch/
    );

    // Delete a required expression file -> missing file must fail loudly
    fs.unlinkSync(targetWebp);
    assert.throws(
      () => verifyPackedAssets({ outDir, id: 'sample' }),
      /missing file/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ComfyUI workflow templates resolve cleanly with zero leftover placeholders', () => {
  for (const wf of ['concept', 'loop', 'stinger']) {
    const graph = resolveWorkflowTemplate(wf, {
      prompt: 'test dealer bust',
      negativePrompt: 'blurry',
      inputImage: 'dealer_confident.png',
      outputPrefix: `tg_test_${wf}`,
      seed: 12345,
    });
    const serialized = JSON.stringify(graph);
    assert.ok(!serialized.includes('{{'), `Unresolved placeholder in ${wf} workflow`);
    assert.ok(Object.keys(graph).length >= 8);
  }
});

test('packAssets + verifyPackedAssets supports optional Track 2 video loops within budget', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bust-loop-test-'));
  const rawDir = path.join(tmpDir, 'raw');
  const outDir = path.join(tmpDir, 'out');
  const rawChar = path.join(rawDir, 'loopchar');
  fs.mkdirSync(rawChar, { recursive: true });

  try {
    fs.copyFileSync(SAMPLE_GLB, path.join(rawChar, 'bust.glb'));
    for (const expr of EXPRESSIONS) {
      execFileSync(
        'ffmpeg',
        ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=#1e293b:s=512x512', '-frames:v', '1', path.join(rawChar, `${expr}.png`)],
        { stdio: 'pipe' }
      );
    }
    // Synthesize a 2-second 24fps mp4 raw loop for `confident`
    execFileSync(
      'ffmpeg',
      ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=#0f172a:s=512x512:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(rawChar, 'confident.mp4')],
      { stdio: 'pipe' }
    );

    const packed = packAssets({ rawDir, outDir, id: 'loopchar' });
    const conf = packed.manifest.characters.loopchar.expressions.confident;
    assert.ok(conf.loopWebm?.file.endsWith('confident.webm'));
    assert.ok(conf.loopMp4?.file.endsWith('confident.mp4'));
    assert.ok(fs.existsSync(path.join(outDir, conf.loopWebm.file)));
    assert.ok(fs.existsSync(path.join(outDir, conf.loopMp4.file)));

    const verified = verifyPackedAssets({ outDir, id: 'loopchar' });
    assert.deepEqual(verified.verifiedCharacters, ['loopchar']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
