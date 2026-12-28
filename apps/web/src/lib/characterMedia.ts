/**
 * Character visual media adapter backed by @trading-game/shared's single
 * Character = data registry (#34, #35, #49-#51).
 */

import {
  BUILT_IN_CHARACTERS,
  TELL_EXPRESSIONS,
  getCharacter,
  type CharacterExpressionMedia,
  type CharacterModel3D,
  type CharacterRecord,
  type CharacterType,
  type TellExpression,
} from '@trading-game/shared';

export {
  TELL_EXPRESSIONS,
  type CharacterExpressionMedia,
  type CharacterModel3D,
  type TellExpression,
};

export interface CharacterMedia {
  id: string;
  slug: string;
  name: string;
  voiceId: string;
  accentColor: string;
  fallbackEmoji: string;
  expressions: Record<TellExpression, CharacterExpressionMedia>;
  model3d: CharacterModel3D;
}

function toCharacterMedia(rec: CharacterRecord): CharacterMedia {
  return {
    id: rec.id,
    slug: rec.slug,
    name: rec.name,
    voiceId: rec.voice.voiceId,
    accentColor: rec.media.accentColor,
    fallbackEmoji: rec.media.fallbackEmoji,
    expressions: rec.media.expressions,
    model3d: rec.media.model3d,
  };
}

export const CHARACTER_MEDIA: Record<CharacterType, CharacterMedia> = {
  DEALER: toCharacterMedia(BUILT_IN_CHARACTERS.DEALER),
  BULL: toCharacterMedia(BUILT_IN_CHARACTERS.BULL),
  BEAR: toCharacterMedia(BUILT_IN_CHARACTERS.BEAR),
  WHALE: toCharacterMedia(BUILT_IN_CHARACTERS.WHALE),
  ROOKIE: toCharacterMedia(BUILT_IN_CHARACTERS.ROOKIE),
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
 * Resolve any built-in or custom-registered character's media record safely;
 * unknown IDs fall back to DEALER without throwing.
 */
export function getCharacterMedia(character?: string | null): CharacterMedia {
  return toCharacterMedia(getCharacter(character));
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
