import React, { Component, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { AVATAR_3D_ENABLED } from '../lib/featureFlags';
import {
  getCharacterMedia,
  normalizeTellExpression,
  selectStillUrl,
  type CharacterMedia,
  type TellExpression,
} from '../lib/characterMedia';

// Code-split Three.js + React Three Fiber so initial bundle never pays 3D cost.
const LazyCharacterBust3D = React.lazy(() => import('./CharacterBust3D'));

export interface CharacterPortraitProps {
  /** Character key (DEALER | BULL | BEAR | WHALE | ROOKIE); unknown keys fall back safely. */
  character?: string | null;
  /** Canonical TellExpression or legacy CharacterExpression. Defaults to 'neutral'. */
  expression?: string | null;
  /** Square display size in CSS pixels. Sizes <= 56 always stay 2D .webp for mobile performance. */
  size?: number;
  /**
   * 'auto' (default): 2D .webp at <= 56 px or reduced-motion/no-WebGL, upgrades to lazy 3D above 56 px.
   * '2d': always render crisp .webp portrait (with emoji fallback).
   * '3d': prefer lazy 3D bust (still degrades cleanly to 2D .webp on WebGL/load errors).
   */
  mode?: 'auto' | '2d' | '3d';
  /** Visual speaker ring + audio-reactive mouthOpen lip-sync when in 3D mode. */
  speaking?: boolean;
  /** Render circular avatar frame (default true). */
  rounded?: boolean;
  className?: string;
  alt?: string;
}

let cachedWebGLSupport: boolean | null = null;

export function detectWebGLSupport(): boolean {
  if (cachedWebGLSupport !== null) return cachedWebGLSupport;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    cachedWebGLSupport = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    cachedWebGLSupport = Boolean(gl);
  } catch {
    cachedWebGLSupport = false;
  }
  return cachedWebGLSupport;
}

/** Test helper to reset cached WebGL detection between test cases. */
export function resetWebGLSupportCache(): void {
  cachedWebGLSupport = null;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(mq.matches);
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, []);

  return reduced;
}

interface BoundaryProps {
  fallback: React.ReactNode;
  onError?: () => void;
  children: React.ReactNode;
}

interface BoundaryState {
  hasError: boolean;
}

class Avatar3DErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { hasError: false };

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export function resolveAvatarRenderMode(opts: {
  mode: 'auto' | '2d' | '3d';
  size: number;
  reducedMotion: boolean;
  webglSupported: boolean;
  avatar3dEnabled: boolean;
  failed3d: boolean;
}): '2d' | '3d' {
  if (opts.mode === '2d') return '2d';
  if (!opts.avatar3dEnabled || !opts.webglSupported || opts.failed3d) return '2d';
  if (opts.reducedMotion) return '2d';
  if (opts.mode === 'auto' && opts.size <= 56) return '2d';
  return '3d';
}

function StillImage({
  media,
  expression,
  size,
  alt,
}: {
  media: CharacterMedia;
  expression: TellExpression;
  size: number;
  alt: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = useMemo(() => selectStillUrl(media, expression, size), [media, expression, size]);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  if (imgFailed) {
    return (
      <span
        className="character-portrait__fallback"
        role="img"
        aria-label={alt}
        style={{ fontSize: Math.max(16, Math.round(size * 0.55)) }}
      >
        {media.fallbackEmoji}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      className="character-portrait__img"
      onError={() => setImgFailed(true)}
    />
  );
}

export default function CharacterPortrait({
  character,
  expression = 'neutral',
  size = 48,
  mode = 'auto',
  speaking = false,
  rounded = true,
  className = '',
  alt,
}: CharacterPortraitProps) {
  const media = useMemo(() => getCharacterMedia(character), [character]);
  const normalizedExpr = useMemo(() => normalizeTellExpression(expression), [expression]);
  const reducedMotion = usePrefersReducedMotion();
  const [failed3d, setFailed3d] = useState(false);

  // Reset 3D failure state if character model changes
  useEffect(() => {
    setFailed3d(false);
  }, [media.id]);

  const handle3dError = useCallback(() => {
    setFailed3d(true);
  }, []);

  const webglSupported = mode !== '2d' ? detectWebGLSupport() : false;
  const effectiveMode = resolveAvatarRenderMode({
    mode,
    size,
    reducedMotion,
    webglSupported,
    avatar3dEnabled: AVATAR_3D_ENABLED,
    failed3d,
  });

  const label = alt ?? `${media.name} (${normalizedExpr})`;
  const stillFallback = (
    <StillImage media={media} expression={normalizedExpr} size={size} alt={label} />
  );

  return (
    <span
      className={[
        'character-portrait',
        rounded ? 'character-portrait--rounded' : '',
        speaking ? 'character-portrait--speaking' : '',
        effectiveMode === '3d' ? 'character-portrait--3d' : 'character-portrait--2d',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      data-character={media.id}
      data-expression={normalizedExpr}
      data-render-mode={effectiveMode}
      style={{
        width: size,
        height: size,
        borderColor: media.accentColor,
      }}
    >
      {effectiveMode === '3d' ? (
        <Avatar3DErrorBoundary fallback={stillFallback} onError={handle3dError}>
          <Suspense fallback={stillFallback}>
            <LazyCharacterBust3D
              media={media}
              expression={normalizedExpr}
              reducedMotion={reducedMotion}
              speaking={speaking}
              onWebGLFailure={handle3dError}
            />
          </Suspense>
        </Avatar3DErrorBoundary>
      ) : (
        stillFallback
      )}
    </span>
  );
}
