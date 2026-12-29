#!/usr/bin/env node
/**
 * Remote ComfyUI SSH batch runner (monk -> seshat over localhost SSH tunnel).
 *
 * Never exposes ComfyUI publicly: connects strictly to seshat's 127.0.0.1:8188
 * over an ephemeral `ssh -N -L <localPort>:127.0.0.1:8188 seshat` tunnel, submits
 * versioned API workflows from `assets/pipeline/workflows/`, downloads outputs into
 * `assets/raw/<id>/`, and tears down the tunnel cleanly on exit.
 *
 * Usage:
 *   node scripts/assets/run-comfy-batch.mjs --workflow loop --id dealer --expression confident \
 *     --image assets/raw/dealer/confident.png [--seed 42] [--ensure-comfy] [--pack]
 *   node scripts/assets/run-comfy-batch.mjs --workflow concept --id bull --dry-run
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const WORKFLOW_FILES = {
  concept: path.join(REPO_ROOT, 'assets', 'pipeline', 'workflows', 'concept_sheet_sdxl.json'),
  loop: path.join(REPO_ROOT, 'assets', 'pipeline', 'workflows', 'loop_wan22_i2v.json'),
  stinger: path.join(REPO_ROOT, 'assets', 'pipeline', 'workflows', 'stinger_wan22.json'),
};

const DEFAULT_NEGATIVE =
  'blurry, deformed face, extra limbs, text, watermark, logo, lowres, jittery camera, cut frame';

const EXPRESSION_PROMPTS = {
  neutral: 'calm composed poker face, subtle steady breathing, minimal eye blink',
  confident: 'confident slight smirk, subtle chin lift, calm assured gaze',
  nervous: 'subtle nervous swallow, quick anxious side-glance, tense brow',
  gloating: 'broad triumphant grin, slight confident lean forward, amused expression',
  tilted: 'furrowed scowl, sharp frustrated exhale, tense jaw glare',
};

const CAST_DEFAULT_PROMPTS = {
  dealer: 'stylized 3D bust portrait of a poised market-maker dealer in black suit and indigo bowtie',
  bull: 'stylized 3D bust portrait of an energetic momentum trader in emerald jacket with auburn hair',
  bear: 'stylized 3D bust portrait of a skeptical contrarian analyst with dark-rimmed glasses and crimson turtleneck',
  whale: 'stylized 3D bust portrait of an institutional heavyweight trader with silver hair and cyan-tinted sunglasses',
  rookie: 'stylized 3D bust portrait of an enthusiastic young trader in amber hoodie with headphones around neck',
};

export function resolveWorkflowTemplate(workflowName, vars) {
  const wfPath = WORKFLOW_FILES[workflowName];
  if (!wfPath || !fs.existsSync(wfPath)) {
    throw new Error(`Unknown workflow '${workflowName}' (expected: ${Object.keys(WORKFLOW_FILES).join(', ')})`);
  }
  const raw = JSON.parse(fs.readFileSync(wfPath, 'utf8'));

  const substitute = (val) => {
    if (typeof val === 'string') {
      if (val === '{{SEED}}') return Number(vars.seed);
      return val
        .replaceAll('{{PROMPT}}', vars.prompt)
        .replaceAll('{{NEGATIVE_PROMPT}}', vars.negativePrompt)
        .replaceAll('{{INPUT_IMAGE}}', vars.inputImage ?? '')
        .replaceAll('{{OUTPUT_PREFIX}}', vars.outputPrefix);
    }
    if (Array.isArray(val)) return val.map(substitute);
    if (val && typeof val === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = substitute(v);
      }
      return out;
    }
    return val;
  };

  return substitute(raw);
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForComfyReady(baseUrl, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/system_stats`);
      if (res.ok) return;
    } catch {
      // keep waiting until tunnel / server comes up
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`Timed out waiting for ComfyUI at ${baseUrl}`);
}

function ensureRemoteComfyLocalhost(host) {
  // Starts ComfyUI strictly bound to 127.0.0.1:8188 (never 0.0.0.0) if not already listening.
  // Prefers the existing user systemd unit (`comfyui.service`) when present on seshat.
  execFileSync(
    'ssh',
    [
      '-o', 'ConnectTimeout=10',
      '-o', 'BatchMode=yes',
      host,
      [
        'if ss -tln 2>/dev/null | grep -q "127.0.0.1:8188 "; then exit 0; fi;',
        'if systemctl --user list-unit-files comfyui.service 2>/dev/null | grep -q comfyui.service; then',
        '  systemctl --user start comfyui.service && exit 0;',
        'fi;',
        'cd "$HOME/tools/ComfyUI" && mkdir -p logs;',
        'VIRTUAL_ENV="$HOME/tools/ComfyUI/venv" PATH="$HOME/tools/ComfyUI/venv/bin:$PATH"',
        'nohup "$HOME/tools/ComfyUI/venv/bin/python" main.py --listen 127.0.0.1 --port 8188',
        '> logs/trading-game-batch.log 2>&1 < /dev/null &',
      ].join(' '),
    ],
    { stdio: 'inherit' },
  );
}

async function uploadImageToComfy(baseUrl, localImagePath) {
  const fileBuf = fs.readFileSync(localImagePath);
  const fileName = `tg_${Date.now()}_${path.basename(localImagePath)}`;
  const form = new FormData();
  form.append('image', new Blob([fileBuf]), fileName);
  form.append('overwrite', 'true');

  const res = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    throw new Error(`ComfyUI image upload failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return data.name || fileName;
}

async function queueAndWait(baseUrl, workflow, timeoutMs = 600000) {
  const submitRes = await fetch(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }),
  });
  if (!submitRes.ok) {
    throw new Error(`ComfyUI /prompt rejected (${submitRes.status}): ${await submitRes.text()}`);
  }
  const { prompt_id: promptId } = await submitRes.json();
  if (!promptId) throw new Error('ComfyUI returned no prompt_id');
  console.log(`[run-comfy-batch] queued prompt_id=${promptId}`);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const histRes = await fetch(`${baseUrl}/history/${promptId}`);
    if (histRes.ok) {
      const hist = await histRes.json();
      const entry = hist[promptId];
      if (entry) {
        if (entry.status?.status_str === 'error') {
          throw new Error(`ComfyUI execution error: ${JSON.stringify(entry.status.messages)}`);
        }
        if (entry.outputs && Object.keys(entry.outputs).length > 0) {
          return entry.outputs;
        }
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for prompt_id=${promptId}`);
}

async function downloadOutputs(baseUrl, outputs, destDir, targetBaseName) {
  fs.mkdirSync(destDir, { recursive: true });
  const saved = [];

  for (const nodeOut of Object.values(outputs)) {
    const items = [...(nodeOut.images || []), ...(nodeOut.gifs || []), ...(nodeOut.videos || [])];
    for (const item of items) {
      const qs = new URLSearchParams({
        filename: item.filename,
        subfolder: item.subfolder || '',
        type: item.type || 'output',
      });
      const res = await fetch(`${baseUrl}/view?${qs.toString()}`);
      if (!res.ok) {
        throw new Error(`Failed downloading ${item.filename} (${res.status})`);
      }
      const ext = path.extname(item.filename) || '.bin';
      const outPath = path.join(destDir, `${targetBaseName}${ext}`);
      fs.writeFileSync(outPath, Buffer.from(await res.arrayBuffer()));
      saved.push(outPath);
    }
  }
  return saved;
}

export function parseArgs(argv) {
  const opts = {
    workflow: 'loop',
    id: 'dealer',
    expression: 'neutral',
    image: null,
    prompt: null,
    negativePrompt: DEFAULT_NEGATIVE,
    seed: 42,
    host: process.env.SESHAT_HOST || 'seshat',
    minVram: 14000,
    outDir: path.join(REPO_ROOT, 'assets', 'raw'),
    ensureComfy: false,
    pack: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--workflow') opts.workflow = argv[++i];
    else if (a === '--id') opts.id = argv[++i];
    else if (a === '--expression') opts.expression = argv[++i];
    else if (a === '--image') opts.image = argv[++i];
    else if (a === '--prompt') opts.prompt = argv[++i];
    else if (a === '--negative') opts.negativePrompt = argv[++i];
    else if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a === '--host') opts.host = argv[++i];
    else if (a === '--min-vram') opts.minVram = Number(argv[++i]);
    else if (a === '--out-dir') opts.outDir = argv[++i];
    else if (a === '--ensure-comfy') opts.ensureComfy = true;
    else if (a === '--pack') opts.pack = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const charPrompt = CAST_DEFAULT_PROMPTS[opts.id] || `stylized 3D bust portrait of ${opts.id}`;
  const exprPrompt = EXPRESSION_PROMPTS[opts.expression] || opts.expression;
  const prompt = opts.prompt || `${charPrompt}, ${exprPrompt}`;
  const outputPrefix = `tg_${opts.id}_${opts.expression}_${opts.workflow}`;

  if (opts.workflow === 'loop' && !opts.image && !opts.dryRun) {
    throw new Error('--image <path/to/512px.png> is required for --workflow loop');
  }

  if (opts.dryRun) {
    const resolved = resolveWorkflowTemplate(opts.workflow, {
      prompt,
      negativePrompt: opts.negativePrompt,
      inputImage: opts.image ? path.basename(opts.image) : 'placeholder.png',
      outputPrefix,
      seed: opts.seed,
    });
    console.log(JSON.stringify({ workflow: opts.workflow, id: opts.id, expression: opts.expression, promptGraph: resolved }, null, 2));
    return;
  }

  // 1. Preflight check on seshat
  const preflightScript = path.join(__dirname, 'seshat-preflight.sh');
  execFileSync('bash', [preflightScript, '--host', opts.host, '--min-vram', String(opts.minVram)], {
    stdio: 'inherit',
  });

  if (opts.ensureComfy) {
    console.log(`[run-comfy-batch] ensuring ComfyUI on ${opts.host}:127.0.0.1:8188 ...`);
    ensureRemoteComfyLocalhost(opts.host);
  }

  // 2. Open ephemeral SSH localhost tunnel
  const localPort = await getFreeLocalPort();
  const baseUrl = `http://127.0.0.1:${localPort}`;
  const tunnel = spawn(
    'ssh',
    [
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'BatchMode=yes',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:8188`,
      opts.host,
    ],
    { stdio: 'inherit' },
  );

  try {
    await waitForComfyReady(baseUrl, opts.ensureComfy ? 90000 : 15000);

    let remoteImageName = '';
    if (opts.image) {
      remoteImageName = await uploadImageToComfy(baseUrl, path.resolve(opts.image));
      console.log(`[run-comfy-batch] uploaded ${opts.image} -> ${remoteImageName}`);
    }

    const graph = resolveWorkflowTemplate(opts.workflow, {
      prompt,
      negativePrompt: opts.negativePrompt,
      inputImage: remoteImageName,
      outputPrefix,
      seed: opts.seed,
    });

    const outputs = await queueAndWait(baseUrl, graph);
    const destDir = path.join(path.resolve(opts.outDir), opts.id);
    const saved = await downloadOutputs(baseUrl, outputs, destDir, opts.expression);
    console.log(`[run-comfy-batch] saved ${saved.length} file(s): ${saved.join(', ')}`);

    if (opts.pack) {
      execFileSync('node', [path.join(__dirname, 'pack-assets.mjs'), '--id', opts.id], {
        stdio: 'inherit',
      });
    }
  } finally {
    tunnel.kill('SIGTERM');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[run-comfy-batch] ERROR: ${err.message}`);
    process.exit(1);
  });
}
