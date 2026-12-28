import { describe, expect, test } from 'vitest';
import {
  CHARACTER_MEDIA,
  TELL_EXPRESSIONS,
  getCharacterMedia,
  normalizeTellExpression,
  selectStillUrl,
} from './characterMedia';

describe('characterMedia registry', () => {
  test('defines all 5 core personas with 5 expressions and 3D morph targets', () => {
    for (const id of ['DEALER', 'BULL', 'BEAR', 'WHALE', 'ROOKIE'] as const) {
      const media = CHARACTER_MEDIA[id];
      expect(media.id).toBe(id);
      expect(media.model3d.glb).toBe(`/assets/characters/${media.slug}/bust.glb`);
      expect(media.model3d.morphTargets.mouthOpen).toBe('mouthOpen');
      for (const expr of TELL_EXPRESSIONS) {
        expect(media.expressions[expr].still64).toContain(`/${media.slug}/${expr}-64.webp`);
        expect(media.expressions[expr].still256).toContain(`/${media.slug}/${expr}-256.webp`);
        expect(media.expressions[expr].still512).toContain(`/${media.slug}/${expr}-512.webp`);
      }
    }
  });

  test('falls back safely to DEALER for unknown or missing characters', () => {
    expect(getCharacterMedia('UNKNOWN_BOT').id).toBe('DEALER');
    expect(getCharacterMedia('').id).toBe('DEALER');
    expect(getCharacterMedia(null).id).toBe('DEALER');
    expect(getCharacterMedia('whale').id).toBe('WHALE');
  });

  test('normalizes canonical and legacy expression names safely', () => {
    expect(normalizeTellExpression('gloating')).toBe('gloating');
    expect(normalizeTellExpression('celebrating')).toBe('gloating');
    expect(normalizeTellExpression('worried')).toBe('nervous');
    expect(normalizeTellExpression('happy')).toBe('confident');
    expect(normalizeTellExpression('shocked')).toBe('tilted');
    expect(normalizeTellExpression('sad')).toBe('tilted');
    expect(normalizeTellExpression('totally-unknown')).toBe('neutral');
    expect(normalizeTellExpression(undefined)).toBe('neutral');
  });

  test('selects smallest crisp still resolution for target display size', () => {
    const bull = getCharacterMedia('BULL');
    expect(selectStillUrl(bull, 'confident', 44)).toBe('/assets/characters/bull/confident-64.webp');
    expect(selectStillUrl(bull, 'confident', 120)).toBe('/assets/characters/bull/confident-256.webp');
    expect(selectStillUrl(bull, 'confident', 320)).toBe('/assets/characters/bull/confident-512.webp');
  });
});
