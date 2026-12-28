/**
 * Declarative character visual media registry (Track 1: Blender .glb + .webp stills,
 * extensible to Track 2 ComfyUI .webm/.mp4 loops without changing UI call sites).
 *
 * Aligns with #34 (Character = data), #35 (Avatar art), #49/#50/#51.
 */

import { CHARACTER_VOICES } from '@trading-game/shared';

export type TellExpression = 'neutral' | 'confident' | 'nervous' | 'gloating' | 'tilted';

export const TELL_EXPRESSIONS: readonly TellExpression[] = [
  'neutral',
  'confident',
  'nervous',
  'gloating',
  'tilted',
] as const;

export interface CharacterExpressionMedia {
  still64: string;
  still256: string;
  still512: string;
  /** Optional Track 2 ComfyUI Wan 2.2 animated loops */
  loopWebm?: string;
  loopMp4?: string;
}

export interface CharacterModel3D {
  glb: string;
  morphTargets: Record<Exclude<TellExpression, 'neutral'> | 'mouthOpen', string>;
}

export interface CharacterMedia {
  id: 'DEALER' | 'BULL' | 'BEAR' | 'WHALE' | 'ROOKIE';
  slug: 'dealer' | 'bull' | 'bear' | 'whale' | 'rookie';
  name: string;
  voiceId: string;
  accentColor: string;
  fallbackEmoji: string;
  expressions: Record<TellExpression, CharacterExpressionMedia>;
  model3d: CharacterModel3D;
}

const ASSET_BASE = '/assets/characters';

const STANDARD_MORPH_TARGETS: CharacterModel3D['morphTargets'] = {
  confident: 'confident',
  nervous: 'nervous',
  gloating: 'gloating',
  tilted: 'tilted',
  mouthOpen: 'mouthOpen',
};

function buildExpressions(slug: string): Record<TellExpression, CharacterExpressionMedia> {
  const map = {} as Record<TellExpression, CharacterExpressionMedia>;
  for (const expr of TELL_EXPRESSIONS) {
    map[expr] = {
      still64: `${ASSET_BASE}/${slug}/${expr}-64.webp`,
      still256: `${ASSET_BASE}/${slug}/${expr}-256.webp`,
      still512: `${ASSET_BASE}/${slug}/${expr}-512.webp`,
    };
  }
  return map;
}

function makeMedia(
  id: CharacterMedia['id'],
  slug: CharacterMedia['slug'],
  name: string,
  voiceId: string,
  accentColor: string,
  fallbackEmoji: string,
): CharacterMedia {
  return {
    id,
    slug,
    name,
    voiceId,
    accentColor,
    fallbackEmoji,
    expressions: buildExpressions(slug),
    model3d: {
      glb: `${ASSET_BASE}/${slug}/bust.glb`,
      morphTargets: STANDARD_MORPH_TARGETS,
    },
  };
}

export const CHARACTER_MEDIA: Record<CharacterMedia['id'], CharacterMedia> = {
  DEALER: makeMedia('DEALER', 'dealer', 'The Dealer', CHARACTER_VOICES.DEALER, '#6366f1', '\u{1F3B0}'),
  BULL: makeMedia('BULL', 'bull', 'Bull Runner', CHARACTER_VOICES.BULL, '#22c55e', '\u{1F402}'),
  BEAR: makeMedia('BEAR', 'bear', 'Bear Necessities', CHARACTER_VOICES.BEAR, '#ef4444', '\u{1F43B}'),
  WHALE: makeMedia('WHALE', 'whale', 'The Whale', CHARACTER_VOICES.WHALE, '#06b6d4', '\u{1F40B}'),
  ROOKIE: makeMedia('ROOKIE', 'rookie', 'Fresh Trader', CHARACTER_VOICES.ROOKIE, '#f59e0b', '\u{1F476}'),
};

const LEGACY_EXPRESSION_MAP: Record<string, TellExpression> = {
  neutral: 'neutral',
  thinking: 'neutral',
  confident: 'confident',
  happy: 'confident',
  excited: 'confident',
  nervous: 'nervous',
  worried: 'nervous',
  gloating: 'gloating',
  celebrating: 'gloating',
  tilted: 'tilted',
  sad: 'tilted',
  shocked: 'tilted',
};

/**
 * Normalize either a canonical TellExpression or legacy CharacterExpression key.
 * Unknown or empty values safely degrade to 'neutral'.
 */
export function normalizeTellExpression(expression?: string | null): TellExpression {
  if (!expression) return 'neutral';
  const key = expression.trim().toLowerCase();
  return LEGACY_EXPRESSION_MAP[key] ?? 'neutral';
}

/**
 * Resolve a character's media record safely; unknown IDs fall back to DEALER.
 */
export function getCharacterMedia(character?: string | null): CharacterMedia {
  if (!character) return CHARACTER_MEDIA.DEALER;
  const upper = character.trim().toUpperCase() as CharacterMedia['id'];
  return CHARACTER_MEDIA[upper] ?? CHARACTER_MEDIA.DEALER;
}

/**
 * Pick the smallest crisp still asset for a given CSS display size (px).
 */
export function selectStillUrl(
  media: CharacterMedia,
  expression: TellExpression,
  sizePx: number,
): string {
  const expr = media.expressions[expression] ?? media.expressions.neutral;
  if (sizePx <= 72) return expr.still64;
  if (sizePx <= 256) return expr.still256;
  return expr.still512;
}
