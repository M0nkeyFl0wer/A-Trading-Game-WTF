// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import CharacterPortrait, {
  resetWebGLSupportCache,
  resolveAvatarRenderMode,
} from './CharacterPortrait';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('resolveAvatarRenderMode', () => {
  test('keeps small mobile seat avatars (<= 56px) in 2D mode', () => {
    expect(
      resolveAvatarRenderMode({
        mode: 'auto',
        size: 44,
        reducedMotion: false,
        webglSupported: true,
        avatar3dEnabled: true,
        failed3d: false,
      }),
    ).toBe('2d');
  });

  test('upgrades featured sizes (> 56px) to 3D when WebGL is available and motion is allowed', () => {
    expect(
      resolveAvatarRenderMode({
        mode: 'auto',
        size: 72,
        reducedMotion: false,
        webglSupported: true,
        avatar3dEnabled: true,
        failed3d: false,
      }),
    ).toBe('3d');
  });

  test('falls back to 2D on prefers-reduced-motion, missing WebGL, disabled flag, or 3D error', () => {
    expect(
      resolveAvatarRenderMode({
        mode: '3d',
        size: 96,
        reducedMotion: true,
        webglSupported: true,
        avatar3dEnabled: true,
        failed3d: false,
      }),
    ).toBe('2d');
    expect(
      resolveAvatarRenderMode({
        mode: '3d',
        size: 96,
        reducedMotion: false,
        webglSupported: false,
        avatar3dEnabled: true,
        failed3d: false,
      }),
    ).toBe('2d');
    expect(
      resolveAvatarRenderMode({
        mode: '3d',
        size: 96,
        reducedMotion: false,
        webglSupported: true,
        avatar3dEnabled: false,
        failed3d: false,
      }),
    ).toBe('2d');
    expect(
      resolveAvatarRenderMode({
        mode: '3d',
        size: 96,
        reducedMotion: false,
        webglSupported: true,
        avatar3dEnabled: true,
        failed3d: true,
      }),
    ).toBe('2d');
  });
});

describe('<CharacterPortrait />', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetWebGLSupportCache();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  test('renders crisp 2D .webp still for mobile seat size and handles unknown characters safely', () => {
    act(() => {
      root.render(
        React.createElement(CharacterPortrait, {
          character: 'MYSTERY_BOT',
          expression: 'worried',
          size: 44,
        }),
      );
    });

    const wrapper = container.querySelector('.character-portrait');
    expect(wrapper?.getAttribute('data-character')).toBe('DEALER');
    expect(wrapper?.getAttribute('data-expression')).toBe('nervous');
    expect(wrapper?.getAttribute('data-render-mode')).toBe('2d');

    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/assets/characters/dealer/nervous-64.webp');
  });

  test('degrades to fallback emoji when image fails to load', () => {
    act(() => {
      root.render(
        React.createElement(CharacterPortrait, {
          character: 'WHALE',
          expression: 'confident',
          size: 48,
          mode: '2d',
        }),
      );
    });

    const img = container.querySelector('img');
    expect(img).not.toBeNull();

    act(() => {
      img!.dispatchEvent(new Event('error'));
    });

    expect(container.querySelector('img')).toBeNull();
    const fallback = container.querySelector('.character-portrait__fallback');
    expect(fallback?.textContent).toBe('\u{1F40B}');
  });

  test('falls back to 2D portrait when WebGL is unavailable even in 3d mode', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    act(() => {
      root.render(
        React.createElement(CharacterPortrait, {
          character: 'ROOKIE',
          expression: 'gloating',
          size: 96,
          mode: '3d',
        }),
      );
    });

    const wrapper = container.querySelector('.character-portrait');
    expect(wrapper?.getAttribute('data-render-mode')).toBe('2d');
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/assets/characters/rookie/gloating-256.webp');
  });
});
