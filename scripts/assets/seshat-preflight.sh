#!/usr/bin/env bash
# Preflight check before running remote ComfyUI batches on seshat over SSH.
# Verifies:
#   1. SSH reachability (BatchMode, no interactive hang)
#   2. RTX 4090 GPU present with sufficient free VRAM (default >= 14000 MiB)
#   3. ~/tools/ComfyUI + venv present on seshat
#   4. Required open-weights models present (SDXL + Wan 2.2 I2V 14B fp8 + 4-step LoRAs)
#   5. ComfyUI listener status on 127.0.0.1:8188 (flags unsafe 0.0.0.0 bind if detected)
#
# Usage:
#   scripts/assets/seshat-preflight.sh [--min-vram 14000] [--host seshat]
set -euo pipefail

HOST="${SESHAT_HOST:-seshat}"
MIN_VRAM_MB="${MIN_VRAM_MB:-14000}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="$2"
      shift 2
      ;;
    --min-vram)
      MIN_VRAM_MB="$2"
      shift 2
      ;;
    *)
      echo "[seshat-preflight] Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

echo "[seshat-preflight] checking SSH reachability -> ${HOST} ..."
if ! ssh -o ConnectTimeout=8 -o BatchMode=yes "${HOST}" "true" 2>/dev/null; then
  echo "[seshat-preflight] FAIL: cannot reach '${HOST}' via SSH (is seshat online and in ~/.ssh/config?)" >&2
  exit 1
fi

REMOTE_OUT=$(ssh -o ConnectTimeout=10 -o BatchMode=yes "${HOST}" bash -s -- "${MIN_VRAM_MB}" <<'REMOTE_EOF'
set -euo pipefail
MIN_VRAM_MB="$1"
COMFY="$HOME/tools/ComfyUI"

if ! command -v nvidia-smi >/dev/null 2>&1; then
  echo "ERR:nvidia-smi not found on remote host"
  exit 1
fi

GPU_LINE=$(nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits | head -n 1)
GPU_NAME=$(echo "$GPU_LINE" | awk -F',' '{gsub(/^ +| +$/,"",$1); print $1}')
VRAM_TOTAL=$(echo "$GPU_LINE" | awk -F',' '{gsub(/^ +| +$/,"",$2); print $2}')
VRAM_FREE=$(echo "$GPU_LINE" | awk -F',' '{gsub(/^ +| +$/,"",$3); print $3}')

echo "GPU:${GPU_NAME}|TOTAL:${VRAM_TOTAL}|FREE:${VRAM_FREE}"

if (( VRAM_FREE < MIN_VRAM_MB )); then
  echo "ERR:free VRAM ${VRAM_FREE} MiB < required ${MIN_VRAM_MB} MiB (another job may be using the GPU)"
  exit 1
fi

if [[ ! -x "$COMFY/venv/bin/python" || ! -f "$COMFY/main.py" ]]; then
  echo "ERR:ComfyUI not found at $COMFY"
  exit 1
fi

REQUIRED_MODELS=(
  "models/checkpoints/sdxl_base.safetensors"
  "models/vae/sdxl_vae.safetensors"
  "models/ipadapter/ip-adapter-plus_sdxl_vit-h.safetensors"
  "models/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors"
  "models/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"
  "models/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors"
  "models/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors"
  "models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors"
  "models/vae/wan_2.1_vae.safetensors"
)

MISSING=()
for rel in "${REQUIRED_MODELS[@]}"; do
  if [[ ! -s "$COMFY/$rel" ]]; then
    MISSING+=("$rel")
  fi
done

if (( ${#MISSING[@]} > 0 )); then
  echo "ERR:missing required models under $COMFY: ${MISSING[*]}"
  exit 1
fi

LISTEN_LINE=$(ss -tlnp 2>/dev/null | grep ':8188 ' || true)
if [[ -z "$LISTEN_LINE" ]]; then
  echo "COMFY:stopped"
elif echo "$LISTEN_LINE" | grep -qE '0\.0\.0\.0:8188|\*:8188|\[::\]:8188'; then
  echo "ERR:ComfyUI is listening on a public interface ($LISTEN_LINE) — bind strictly to 127.0.0.1:8188"
  exit 1
else
  echo "COMFY:running-localhost"
fi
REMOTE_EOF
) || {
  echo "[seshat-preflight] FAIL:" >&2
  echo "$REMOTE_OUT" >&2
  exit 1
}

echo "$REMOTE_OUT" | while IFS= read -r line; do
  echo "[seshat-preflight] ${line}"
done
echo "[seshat-preflight] PASS (${HOST} ready, >= ${MIN_VRAM_MB} MiB free VRAM, models verified)"
