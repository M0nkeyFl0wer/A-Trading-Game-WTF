# Spec: Open / FOSS Character Visuals — Real-Time 3D First (Track 1) + Optional ComfyUI Cinematics (Track 2)

**Status:** Approved direction (owner decision: 100% open/FOSS stack — **Track 1: Blender → React Three Fiber real-time 3D first**, then **Track 2: ComfyUI Wan 2.2 pre-rendered cinematics on `seshat` potentially**).
**Scope:** Replace placeholder emoji avatars (`TradingFloor`, `SeatAvatars`, `CharacterStrip`) with real-time 3D character busts (`.glb` with expression morph targets + audio-reactive ElevenLabs lip-sync) plus matching Blender-rendered `.webp` portraits for 40 px mobile seats and fallback, with a clean extension seam for ComfyUI/Wan 2.2 cinematic loops & stingers.
**Related Issues:** Builds on `#34` (Character = data), `#29` (Composure & tells), `#35` (Avatar art), `#36` (Wire expressions to composure), `#37` (Mobile portrait table), `#32` (The Reveal).

---

## 1. Goals & Non-Goals

### Goals
1. **100% FOSS / open-weights stack** — Blender 4.0 + Three.js / React Three Fiber (`@react-three/fiber`, MIT) for real-time 3D, and ComfyUI + open-weights Wan 2.2 / SDXL on `seshat` for concept/texture assist and optional Track 2 cinematics. No Unreal Engine royalties, no Pixel Streaming, no paid Higgsfield SaaS.
2. **Track 1 ships complete on its own** — real-time 3D busts (`.glb`) + Blender-rendered 2D `.webp` expression stills give every desktop and mobile player cohesive, expressive characters immediately.
3. **Track 1 feeds Track 2 cleanly** — the exact camera-locked stills rendered from Blender in Track 1 serve as framing-locked keyframes for Wan 2.2 I2V on `seshat` if/when Track 2 cinematic loops & Reveal stingers are built.
4. **Zero runtime dependency on `seshat`** — `seshat` (RTX 4090) is strictly an offline **build-time asset & render/generation host** accessed over SSH. Every shipped asset is static under `apps/web/public/assets/characters/` so gameplay works reliably on `monk` and over Cloudflare Tunnel even when `seshat` is busy or offline.
5. **Gameplay-first legibility** — tells are a core mechanic (`#29`, `#35`, `#36`). Every expression must read clearly at **40–48 px** (mobile seat chips) and at **256–512 px** (active speaker, lobby hero, debrief).
6. **Data-driven** — adding a 6th character requires only a data record (`#34`) plus an asset folder, never hardcoded UI branches.

### Non-Goals
- Rewriting the game client in Godot or Unreal Engine (stays inside `apps/web` React 18 + Vite + TypeScript).
- Running diffusion, video, or Blender rendering live during a game session.
- Exposing ComfyUI on any public network interface (SSH localhost forwarding or batch SSH only).

---

## 2. Verified Two-Machine Architecture (`monk` + `seshat`)

| Role | Host | Verified Hardware & Tooling | Responsibilities |
|---|---|---|---|
| **Local Authoring, Rigging & Web Dev** | `monk` (local workstation) | **GTX 1060 3 GB**, **Blender 4.0.2** (`/usr/bin/blender`), **FFmpeg** (`/usr/bin/ffmpeg`), Node 22 / pnpm | Interactive Blender modeling/rigging/shape keys, fast headless `.glb` Draco export & validation, FFmpeg packaging, React Three Fiber + Vite integration & testing |
| **Remote GPU Asset Factory (build-time)** | `seshat` (via `ssh seshat`) | **RTX 4090 (24 GB VRAM)**, 2.8 TB free on `/home`, ComfyUI at `~/tools/ComfyUI` (`venv/bin/python`), FFmpeg | **Track 1 assist:** SDXL + IP-Adapter Plus concept sheets & stylized character textures (optional headless Blender Cycles baking if needed). **Track 2 (potential):** Wan 2.2 I2V 14B fp8 (+ LightX2V 4-step LoRA) / LTX-Video 13B cinematic reaction loops & Reveal/Winner stingers |

### Already-Installed Models on `seshat:~/tools/ComfyUI/models/`
- **Image & identity consistency:** `sdxl_base.safetensors`, `sdxl_vae.safetensors`, `ip-adapter-plus_sdxl_vit-h.safetensors`, `CLIP-ViT-H-14.safetensors` (`ComfyUI_IPAdapter_plus`)
- **Video (Track 2):** `wan2.2_ti2v_5B_fp16.safetensors` (fast drafts), `wan2.2_i2v_{high,low}_noise_14B_fp8_scaled.safetensors` + `wan2.2_i2v_lightx2v_4steps_lora_v1_{high,low}_noise.safetensors`, `wan2.2_t2v_{high,low}_noise_14B_fp8_scaled.safetensors` + 4-step LoRAs, `ltxv-13b-0.9.8-{dev,distilled}-fp8.safetensors` + spatial/temporal upscalers
- **Encoders, VAEs & Nodes:** `umt5_xxl_fp8_e4m3fn_scaled.safetensors`, `wan2.2_vae.safetensors`, `wan_2.1_vae.safetensors`, `ComfyUI-VideoHelperSuite`, `ComfyUI-Frame-Interpolation`, `ComfyUI-KJNodes`, `ComfyUI-Manager`

---

## 3. Cast & Canonical Expression Contract

The live engine and UI define 5 characters (`api/agents/personalities.ts`, `apps/web/src/lib/elevenlabs.ts`):
`DEALER`, `BULL`, `BEAR`, `WHALE`, `ROOKIE`.

### Canonical Tell Expressions (aligned with `#29`, `#35`, `#36`)
Every character rig and asset pack MUST implement these 5 gameplay-meaningful tell states plus `mouthOpen` for speech:

| Canonical key | Gameplay meaning | Morph target / silhouette at 40 px | Legacy `CharacterExpression` mapping |
|---|---|---|---|
| `neutral` | Poker face / baseline composure | Level gaze, relaxed jaw, balanced lighting | `neutral`, `thinking` |
| `confident` | High composure or faked bluff strength | Chin lift, steady smirk, subtle brow raise | `happy`, `excited` |
| `nervous` | Leaking exposure / low composure | Furrowed inner brow, tense jaw, side-glance | `worried` |
| `gloating` | Won fill / successful bluff / big lead | Wide grin, forward lean, squinted eyes | `celebrating` |
| `tilted` | Blown out / caught bluffing / big loss | Wide eyes or hard scowl, flared brow, red rim | `sad`, `shocked` |
| `mouthOpen` | Active ElevenLabs TTS speaking | Jaw open / viseme blend driven by audio RMS | *(audio-driven overlay)* |

- **Unknown character IDs or missing expressions** MUST degrade safely (`expression -> neutral -> 2D still -> fallbackEmoji`), never throw.

---

## 4. Visual Style & 3D Rig Standards (Track 1)

### Aesthetic
- **Stylized trading-floor characters** (clean, readable proportions, strong silhouettes, expressive brows/eyes/jaw — avoids uncanny valley, keeps triangle count low, and reads at 40 px on mobile).
- **Distinct per-character silhouette & rim accent:**
  - **DEALER:** Crisp market-maker poise, indigo/violet rim (`#6366f1`), calm unreadable baseline.
  - **BULL:** High-energy momentum trader, emerald/gold accent (`#22c55e`), forward lean, bold brows.
  - **BEAR:** Skeptical contrarian analyst, crimson/slate accent (`#ef4444`), glasses / guarded gaze.
  - **WHALE:** Cool institutional heavyweight, deep ocean/cyan accent (`#06b6d4`), heavy poker face (low tell reliability).
  - **ROOKIE:** Wide-eyed newcomer, amber accent (`#f59e0b`), oversized readable tells (high tell reliability).

### Blender 4.0 Bust Rig Contract (`assets/pipeline/blender/`)
- **Origin & framing:** Bust centered at `(0, 0, 0)`, facing `+Y` (exported glTF `+Z`), eyes aligned at consistent height so one shared camera & 3-point lighting rig fits every character.
- **Mesh & texture budgets (enforced by validator):**
  - **Triangles:** ≤ 15,000 tris per bust (target 5,000–10,000 for crisp stylized forms).
  - **Textures:** ≤ 1024×1024 baked PBR (`baseColor`, `roughness/metallic`, optional `normal`), KTX2/WebP embedded.
  - **Export format:** Binary glTF 2.0 (`.glb`) with **Draco mesh compression**, **≤ 2.0 MB per character** (target < 1 MB).
  - **Shape keys (exact names):** `confident`, `nervous`, `gloating`, `tilted`, `mouthOpen` (with `Basis` = `neutral`).
  - **Idle life:** Lightweight procedural head/breath sway + eye blink in R3F (no heavy baked skeletal animation needed for Track 1, though an optional neck/head bone is allowed).
- **Automated 2D still rendering from the same `.blend`:**
  - Headless script (`blender --background <char>.blend --python export_bust.py`) exports BOTH `bust.glb` AND 5 camera-locked expression renders (`neutral`, `confident`, `nervous`, `gloating`, `tilted`), which `pack-assets.mjs` converts to `64`, `256`, and `512` `.webp` portraits.
  - Guarantees 100% visual consistency between 3D busts and 2D mobile seat thumbnails — and automatically produces clean keyframes if Track 2 is activated later.

---

## 5. Runtime Web Integration (`apps/web`)

### Data Model Extension (extends `#34`)
```ts
export type TellExpression = 'neutral' | 'confident' | 'nervous' | 'gloating' | 'tilted';

export interface CharacterExpressionMedia {
  still64: string;
  still256: string;
  still512: string;
  /** Optional Track 2 ComfyUI/Wan 2.2 animated reaction loops */
  loopWebm?: string;
  loopMp4?: string;
}

export interface CharacterMedia {
  accentColor: string;
  fallbackEmoji: string;
  expressions: Record<TellExpression, CharacterExpressionMedia>;
  model3d?: {
    glb: string;
    morphTargets: Record<Exclude<TellExpression, 'neutral'> | 'mouthOpen', string>;
    cameraOffset?: [number, number, number];
  };
}
```

### Progressive `<CharacterAvatar />` Rendering Strategy
Replaces hardcoded emoji maps in `TradingFloor.tsx`, `SeatAvatars.tsx`, and `CharacterStrip.tsx`:

1. **Mobile seat chips (`≤ 56 px`, e.g., 5 seats on a phone):**
   - Renders `still64` / `still256` `.webp` `<img>` (`loading="lazy"`, `decoding="async"`). Zero simultaneous WebGL contexts per seat, instant render, crisp at 40 px.
2. **Real-time 3D stage (`size="md" | "lg"`, lobby character selector, active speaker spotlight, desktop table seats when enabled):**
   - Lazy-loads `@react-three/fiber` + `@react-three/drei` (separate Vite code-split chunk so base bundle stays slim).
   - Uses a **single shared `<Canvas>` with `<View>` portals** (or a single featured-speaker canvas) rather than spawning 5 separate WebGL contexts (browsers cap active WebGL contexts at ~8–16 and phones struggle with multiple canvases).
   - Smoothly interpolates morph target weights (`THREE.MathUtils.damp`) when composure/expression changes (`#36`).
   - Drives `mouthOpen` morph target in real time from a Web Audio `AnalyserNode` tapped onto `voiceService` audio playback (ElevenLabs speech lip-sync), plus subtle procedural idle breathing & blinking.
   - Respects `prefers-reduced-motion` (freezes sway/blink, keeps crisp expression pose or 2D still).
   - Automatic graceful fallback to 2D `.webp` still → `fallbackEmoji` on WebGL context loss, missing `.glb`, or low-power devices; gated cleanly behind `AVATAR_3D_ENABLED` (default on for desktop, opt-in/featured-only on mobile).
3. **Optional Track 2 cinematic overlay (when `.webm`/`.mp4` loops or stingers exist):**
   - Can swap in pre-rendered Wan 2.2 loops for low-WebGL devices or trigger 1.5–2.5 s Reveal (`#32`) / Winner stinger clips without changing the component contract.

---

## 6. Repository & Remote Directory Layout

```text
assets/
  pipeline/
    blender/
      base_bust_template.blend   # Shared camera, 3-point lighting, bust proportions, shape-key scaffold
      export_bust.py             # Headless Blender 4.0 Draco .glb exporter + 5-expression still renderer + validator
      characters/                # Per-character .blend files (or LFS / external if large)
    workflows/                   # Track 1 texture/concept + Track 2 Wan 2.2 ComfyUI API JSONs
      concept_sheet_sdxl.json    # SDXL + IP-Adapter concept & texture assist on seshat
      loop_wan22_i2v.json        # (Track 2) Wan 2.2 I2V 14B + 4-step LoRA reaction loop
      stinger_wan22.json         # (Track 2) Reveal / settlement cinematic stinger
    prompts/
      cast.yaml                  # Visual bible, palettes, prompts, seeds
scripts/
  assets/
    pack-assets.mjs              # monk: FFmpeg still/loop transcode, byte-budget check, manifest.json builder
    seshat-preflight.sh          # Checks ssh seshat, RTX 4090 free VRAM (>=14 GB), ComfyUI status
    run-comfy-batch.mjs          # SSH tunnel to seshat:127.0.0.1:8188 + workflow runner + rsync pull
apps/web/public/assets/characters/
  manifest.json                  # Generated asset manifest (hashes, sizes, formats)
  <character>/                   # dealer | bull | bear | whale | rookie
    bust.glb                     # Draco-compressed 3D bust (<= 2 MB, <= 15k tris)
    <expression>-64.webp         # Mobile thumbnail (<= 8 KB)
    <expression>-256.webp        # Card portrait (<= 25 KB)
    <expression>-512.webp        # Hero/debrief portrait (<= 45 KB)
    <expression>.webm            # (Track 2 optional) VP9 loop <= 250 KB
    <expression>.mp4             # (Track 2 optional) H.264 fallback <= 300 KB
```

### Safe `seshat` Workflow Rules
- Never bind ComfyUI to `0.0.0.0` or expose port `8188`. Bind `127.0.0.1:8188` on `seshat` and tunnel via `ssh -N -L 8188:127.0.0.1:8188 seshat`.
- Always run `seshat-preflight.sh` before queuing jobs (verifies reachability and free VRAM on the shared RTX 4090).
- Raw intermediate renders stay in `seshat:~/projects/trading-game-assets/` and `.gitignore`'d `assets/raw/` on `monk`; only packed runtime assets and lightweight workflow/prompt/script files are committed.

---

## 7. Phased Build Plan & Issue Map

### Track 1 — Real-Time 3D Avatars in `apps/web` (Build First)
1. **Foundations (existing):** `#34` (Character = data) & `#29` (Composure & tells).
2. **Track 1A — Blender 4.0 Bust Template, Headless `.glb` + Still Exporter & Validator (`monk`):**
   - Reusable stylized bust template with standardized framing, 3-point lighting, and shape keys (`confident`, `nervous`, `gloating`, `tilted`, `mouthOpen`).
   - Headless `export_bust.py` + `pack-assets.mjs` outputting Draco `.glb` + 64/256/512 `.webp` stills + `manifest.json` with automated budget & morph-target validation.
   - Optional `seshat` ComfyUI SDXL concept-sheet helper so art direction iterates fast on the RTX 4090.
3. **Track 1B — 5-Character 3D Cast (`DEALER`, `BULL`, `BEAR`, `WHALE`, `ROOKIE`):**
   - Build/customize all 5 stylized busts + 5 expressions each; verify 40 px mobile legibility and `.glb` budgets. Unblocks & delivers `#35`.
4. **Track 1C — React Three Fiber `<CharacterAvatar />` Renderer + ElevenLabs Lip-Sync (`apps/web`):**
   - Lazy-loaded R3F bust renderer (single-canvas / `<View>` architecture), smooth morph-target blending wired to `#36` composure/tells, Web Audio `AnalyserNode` speech lip-sync, automatic 2D `.webp` fallback for mobile seat chips / reduced-motion / WebGL errors. Replaces hardcoded emojis in `TradingFloor`, `SeatAvatars`, and `CharacterStrip`.

### Track 2 — ComfyUI Pre-Rendered Cinematics on `seshat` (Potential Follow-Up)
5. **Track 2A — Reproducible `seshat` ComfyUI SSH Batch Runner & Wan 2.2 Workflows:**
   - `seshat-preflight.sh`, `run-comfy-batch.mjs` over SSH tunnel to `seshat:~/tools/ComfyUI`, versioned Wan 2.2 I2V 14B 4-step LoRA & LTX-Video workflows, `rsync` + `pack-assets.mjs` `.webm`/`.mp4` loop packing.
6. **Track 2B — Cinematic Reaction Loops & Reveal/Settlement Stingers:**
   - Feed Track 1's Blender-rendered character portraits into Wan 2.2 I2V for Higgsfield-style reaction loops and short (1.5–2.5 s) Reveal (`#32`) / Winner stinger clips.

---

## 8. Verification & Acceptance Strategy

1. **Automated asset validation (`monk`):**
   - `export_bust.py --validate`: asserts `<= 15k` tris, Draco compression enabled, `<= 2 MB`, all 5 expression shape keys + `mouthOpen` present.
   - `pack-assets.mjs --verify`: asserts all 5×5 `.webp` stills exist, match byte budgets (`<= 8/25/45 KB`), and match `manifest.json`.
2. **Frontend tests (`apps/web` Vitest):**
   - Unit tests for expression mapping, unknown-character fallback, `prefers-reduced-motion`, WebGL-unavailable fallback to `.webp` → emoji, and lazy chunk isolation (R3F not pulled into initial lobby bundle).
3. **Device & visual QA:**
   - Verify all 5 characters × 5 expressions read clearly at 40–48 px on a 375 px mobile viewport (`#37`/`#38`).
   - Verify 60 fps idle + expression transition + ElevenLabs lip-sync on desktop browser (and clean fallback with WebGL disabled).
