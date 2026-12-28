/**
 * Single source of truth for Character = data (issue #34).
 *
 * Every built-in and user-authored character is defined by one declarative
 * `CharacterRecord` carrying identity, visual media (2D stills + 3D .glb +
 * optional Track 2 video loops), ElevenLabs voice/style, trading strategy &
 * bluff parameters, and composure tell reliability.
 *
 * Adding a 6th character requires only calling `registerCharacter(record)`
 * (pure data) — engine, bots, voice, and UI all resolve from the registry
 * with safe fallback to DEALER for unknown IDs.
 */

import { CHARACTER_VOICES, type VoiceStyle } from './voice';

export type CharacterType = 'DEALER' | 'BULL' | 'BEAR' | 'WHALE' | 'ROOKIE';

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

export interface CharacterMediaSpec {
  accentColor: string;
  fallbackEmoji: string;
  expressions: Record<TellExpression, CharacterExpressionMedia>;
  model3d: CharacterModel3D;
}

export interface CharacterVoiceSpec {
  voiceId: string;
  style: VoiceStyle;
  personaStyle: string;
  catchphrases: readonly string[];
  commentary: readonly string[];
}

export interface CharacterStrategySpec {
  aggressiveness: number;
  riskTolerance: number;
  spreadWidth: number;
  maxPosition: number;
  maxOrdersPerTick: number;
  commentFrequency: number;
  /** Optional character ID this persona defers to in busy order-book markets. */
  yieldsTo?: string;
}

export interface CharacterBluffSpec {
  deception: number;
  consensusPush: number;
  noise: number;
  movesTheCrowd?: boolean;
}

export interface CharacterTellSpec {
  /** Tell reliability in [0, 1]: 0.90 leaks composure, 0.20 fakes poker face. */
  reliability: number;
}

export interface CharacterRecord {
  id: string;
  slug: string;
  name: string;
  role: string;
  traits: readonly string[];
  voice: CharacterVoiceSpec;
  strategy: CharacterStrategySpec;
  bluff: CharacterBluffSpec;
  tells: CharacterTellSpec;
  media: CharacterMediaSpec;
}

const ASSET_BASE = '/assets/characters';

const STANDARD_MORPH_TARGETS: CharacterModel3D['morphTargets'] = {
  confident: 'confident',
  nervous: 'nervous',
  gloating: 'gloating',
  tilted: 'tilted',
  mouthOpen: 'mouthOpen',
};

export function buildCharacterMedia(
  slug: string,
  accentColor: string,
  fallbackEmoji: string,
): CharacterMediaSpec {
  const expressions = {} as Record<TellExpression, CharacterExpressionMedia>;
  for (const expr of TELL_EXPRESSIONS) {
    expressions[expr] = {
      still64: `${ASSET_BASE}/${slug}/${expr}-64.webp`,
      still256: `${ASSET_BASE}/${slug}/${expr}-256.webp`,
      still512: `${ASSET_BASE}/${slug}/${expr}-512.webp`,
    };
  }
  return {
    accentColor,
    fallbackEmoji,
    expressions,
    model3d: {
      glb: `${ASSET_BASE}/${slug}/bust.glb`,
      morphTargets: { ...STANDARD_MORPH_TARGETS },
    },
  };
}

export const BUILT_IN_CHARACTERS: Record<CharacterType, CharacterRecord> = {
  DEALER: {
    id: 'DEALER',
    slug: 'dealer',
    name: 'The Dealer',
    role: 'Market Maker',
    traits: ['calm', 'authoritative', 'neutral'],
    voice: {
      voiceId: CHARACTER_VOICES.DEALER,
      style: 'default',
      personaStyle: 'professional',
      catchphrases: [
        'Place your bets, traders',
        'The market waits for no one',
        'Time to reveal the cards',
        'Trading floor is now open',
      ],
      commentary: [
        'The market is open.',
        'Interesting price action.',
        'Volume picking up.',
      ],
    },
    strategy: {
      aggressiveness: 0.45,
      riskTolerance: 0.4,
      spreadWidth: 3,
      maxPosition: 4,
      maxOrdersPerTick: 2,
      commentFrequency: 0.15,
    },
    bluff: { deception: 0, consensusPush: 0, noise: 2 },
    tells: { reliability: 0.35 },
    media: buildCharacterMedia('dealer', '#6366f1', '\u{1F3B0}'),
  },
  BULL: {
    id: 'BULL',
    slug: 'bull',
    name: 'Bull Runner',
    role: 'Momentum Trader',
    traits: ['optimistic', 'confident', 'risk-taker'],
    voice: {
      voiceId: CHARACTER_VOICES.BULL,
      style: 'excited',
      personaStyle: 'aggressive',
      catchphrases: [
        'To the moon!',
        'Buy the dip!',
        'Diamond hands, baby!',
        'This is just the beginning!',
      ],
      commentary: [
        'This is going up, I can feel it!',
        'Loading up on the long side.',
        "Who's selling at these prices? I'll take them all!",
        'Bull market, baby!',
      ],
    },
    strategy: {
      aggressiveness: 0.75,
      riskTolerance: 0.8,
      spreadWidth: 4,
      maxPosition: 5,
      maxOrdersPerTick: 2,
      commentFrequency: 0.4,
    },
    bluff: { deception: 6, consensusPush: 0.3, noise: 3 },
    tells: { reliability: 0.65 },
    media: buildCharacterMedia('bull', '#22c55e', '\u{1F402}'),
  },
  BEAR: {
    id: 'BEAR',
    slug: 'bear',
    name: 'Bear Necessities',
    role: 'Contrarian Analyst',
    traits: ['pessimistic', 'analytical', 'conservative'],
    voice: {
      voiceId: CHARACTER_VOICES.BEAR,
      style: 'calm',
      personaStyle: 'cautious',
      catchphrases: [
        'The crash is coming',
        'Time to short this',
        'I warned you all',
        'Markets always correct',
      ],
      commentary: [
        "This doesn't add up. I'm selling.",
        'The total is going to be lower than people think.',
        "Everyone's too optimistic. Shorting here.",
        'Classic overvaluation.',
      ],
    },
    strategy: {
      aggressiveness: 0.6,
      riskTolerance: 0.3,
      spreadWidth: 5,
      maxPosition: 3,
      maxOrdersPerTick: 1,
      commentFrequency: 0.3,
    },
    bluff: { deception: -6, consensusPush: 0.3, noise: 3 },
    tells: { reliability: 0.55 },
    media: buildCharacterMedia('bear', '#ef4444', '\u{1F43B}'),
  },
  WHALE: {
    id: 'WHALE',
    slug: 'whale',
    name: 'The Whale',
    role: 'Institutional Heavyweight',
    traits: ['wealthy', 'strategic', 'influential'],
    voice: {
      voiceId: CHARACTER_VOICES.WHALE,
      style: 'dramatic',
      personaStyle: 'mysterious',
      catchphrases: [
        'Small fish swim in my wake',
        'I move markets',
        'Patience brings profits',
        'Follow the smart money',
      ],
      commentary: [
        "I'll make a market. Who wants to trade?",
        "Size for size. Let's go.",
        'Tightening the spread.',
      ],
    },
    strategy: {
      aggressiveness: 0.5,
      riskTolerance: 0.9,
      spreadWidth: 2,
      maxPosition: 8,
      maxOrdersPerTick: 2,
      commentFrequency: 0.2,
    },
    bluff: { deception: 0, consensusPush: 0, noise: 3, movesTheCrowd: true },
    tells: { reliability: 0.20 },
    media: buildCharacterMedia('whale', '#06b6d4', '\u{1F40B}'),
  },
  ROOKIE: {
    id: 'ROOKIE',
    slug: 'rookie',
    name: 'Fresh Trader',
    role: 'Newcomer',
    traits: ['naive', 'enthusiastic', 'learning'],
    voice: {
      voiceId: CHARACTER_VOICES.ROOKIE,
      style: 'excited',
      personaStyle: 'excited',
      catchphrases: [
        'Is this good? Is this bad?',
        'My first big trade!',
        'I read about this online!',
        'YOLO!',
      ],
      commentary: [
        'Uh... is this a good price?',
        "I think I'll buy... no wait, sell... no, buy!",
        'What does everyone else think?',
        'YOLO!',
      ],
    },
    strategy: {
      aggressiveness: 0.4,
      riskTolerance: 0.5,
      spreadWidth: 8,
      maxPosition: 2,
      maxOrdersPerTick: 1,
      commentFrequency: 0.6,
      yieldsTo: 'WHALE',
    },
    bluff: { deception: 0, consensusPush: 0, noise: 8 },
    tells: { reliability: 0.90 },
    media: buildCharacterMedia('rookie', '#f59e0b', '\u{1F476}'),
  },
};

/** Backwards-compatible map derived from BUILT_IN_CHARACTERS. */
export const TELL_RELIABILITY: Record<CharacterType, number> = {
  DEALER: BUILT_IN_CHARACTERS.DEALER.tells.reliability,
  BULL: BUILT_IN_CHARACTERS.BULL.tells.reliability,
  BEAR: BUILT_IN_CHARACTERS.BEAR.tells.reliability,
  WHALE: BUILT_IN_CHARACTERS.WHALE.tells.reliability,
  ROOKIE: BUILT_IN_CHARACTERS.ROOKIE.tells.reliability,
};

const customCharacters = new Map<string, CharacterRecord>();

/** Register a custom/user-authored character at runtime without changing engine/UI code. */
export function registerCharacter(record: CharacterRecord): CharacterRecord {
  const key = record.id.trim().toUpperCase();
  if (!key) throw new Error('Character id must be non-empty');
  const normalized: CharacterRecord = { ...record, id: key };
  customCharacters.set(key, normalized);
  return normalized;
}

/** Remove a custom character from the registry (built-in cast cannot be deleted). */
export function unregisterCharacter(id: string): boolean {
  return customCharacters.delete(id.trim().toUpperCase());
}

/** Check whether an ID exists in either built-in or custom character records. */
export function hasCharacter(id?: string | null): boolean {
  if (!id) return false;
  const key = id.trim().toUpperCase();
  return key in BUILT_IN_CHARACTERS || customCharacters.has(key);
}

/**
 * Resolve a CharacterRecord by ID (case-insensitive).
 * Unknown or empty IDs safely fall back to DEALER so callers never throw.
 */
export function getCharacter(id?: string | null): CharacterRecord {
  if (!id) return BUILT_IN_CHARACTERS.DEALER;
  const key = id.trim().toUpperCase();
  const custom = customCharacters.get(key);
  if (custom) return custom;
  return BUILT_IN_CHARACTERS[key as CharacterType] ?? BUILT_IN_CHARACTERS.DEALER;
}

/** List all built-in + registered custom characters. */
export function listCharacters(): CharacterRecord[] {
  const out = new Map<string, CharacterRecord>(Object.entries(BUILT_IN_CHARACTERS));
  for (const [k, v] of customCharacters.entries()) {
    out.set(k, v);
  }
  return Array.from(out.values());
}
