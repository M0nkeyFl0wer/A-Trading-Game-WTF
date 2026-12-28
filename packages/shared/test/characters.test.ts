import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILT_IN_CHARACTERS,
  TELL_EXPRESSIONS,
  buildCharacterMedia,
  getCharacter,
  hasCharacter,
  listCharacters,
  registerCharacter,
  unregisterCharacter,
} from '../src/characters';

describe('Character = data registry (issue #34)', () => {
  afterEach(() => {
    unregisterCharacter('SHARK');
  });

  it('defines all five built-in characters with complete voice, strategy, bluff, tell, and media specs', () => {
    const ids = ['DEALER', 'BULL', 'BEAR', 'WHALE', 'ROOKIE'] as const;
    expect(listCharacters().map((c) => c.id)).toEqual(ids);

    for (const id of ids) {
      const rec = BUILT_IN_CHARACTERS[id];
      expect(rec.name.length).toBeGreaterThan(0);
      expect(rec.voice.voiceId.length).toBeGreaterThan(0);
      expect(rec.voice.catchphrases.length).toBeGreaterThan(0);
      expect(rec.strategy.maxPosition).toBeGreaterThan(0);
      expect(rec.tells.reliability).toBeGreaterThanOrEqual(0);
      expect(rec.tells.reliability).toBeLessThanOrEqual(1);
      expect(rec.media.model3d.glb).toBe(`/assets/characters/${rec.slug}/bust.glb`);
      for (const expr of TELL_EXPRESSIONS) {
        expect(rec.media.expressions[expr].still64).toContain(`/${rec.slug}/${expr}-64.webp`);
      }
    }
  });

  it('supports adding a sixth character purely as data with zero logic changes', () => {
    const shark = registerCharacter({
      id: 'shark',
      slug: 'shark',
      name: 'Loan Shark',
      role: 'Predatory Arb',
      traits: ['sharp', 'fast', 'opportunistic'],
      voice: {
        voiceId: 'CUSTOM_SHARK_VOICE',
        style: 'dramatic',
        personaStyle: 'sharp',
        catchphrases: ['Blood in the water.'],
        commentary: ['Fading the crowd.'],
      },
      strategy: {
        aggressiveness: 0.85,
        riskTolerance: 0.75,
        spreadWidth: 2,
        maxPosition: 6,
        maxOrdersPerTick: 2,
        commentFrequency: 0.35,
      },
      bluff: { deception: -4, consensusPush: -0.2, noise: 1 },
      tells: { reliability: 0.15 },
      media: buildCharacterMedia('shark', '#ec4899', '\u{1F988}'),
    });

    expect(shark.id).toBe('SHARK');
    expect(hasCharacter('SHARK')).toBe(true);
    expect(getCharacter('shark').name).toBe('Loan Shark');
    expect(getCharacter('SHARK').tells.reliability).toBe(0.15);
    expect(getCharacter('SHARK').bluff.deception).toBe(-4);
    expect(listCharacters()).toHaveLength(6);
  });

  it('falls back safely to DEALER for unknown or missing character IDs', () => {
    expect(hasCharacter('NON_EXISTENT')).toBe(false);
    expect(getCharacter('NON_EXISTENT').id).toBe('DEALER');
    expect(getCharacter('').id).toBe('DEALER');
    expect(getCharacter(null).id).toBe('DEALER');
    expect(getCharacter(undefined).id).toBe('DEALER');
  });
});
