import {
  BUILT_IN_CHARACTERS,
  CHARACTER_VOICES,
  VOICE_SETTINGS,
  type CharacterType,
  type VoiceStyle,
  DEFAULT_VOICE_STYLE,
} from '@trading-game/shared';

export { CHARACTER_VOICES, VOICE_SETTINGS } from '@trading-game/shared';
export type { VoiceStyle } from '@trading-game/shared';

const API_BASE_URL = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const VOICE_PROXY_ENDPOINT = '/api/voice/speak';
const VOICE_PROXY_URL = API_BASE_URL ? `${API_BASE_URL}${VOICE_PROXY_ENDPOINT}` : VOICE_PROXY_ENDPOINT;

// Character personalities derived from @trading-game/shared Character = data (#34)
export const CHARACTER_PERSONALITIES: Record<
  CharacterType,
  {
    name: string;
    voice: string;
    style: string;
    voiceStyle: VoiceStyle;
    traits: readonly string[];
    catchphrases: readonly string[];
  }
> = {
  DEALER: {
    name: BUILT_IN_CHARACTERS.DEALER.name,
    voice: BUILT_IN_CHARACTERS.DEALER.voice.voiceId,
    style: BUILT_IN_CHARACTERS.DEALER.voice.personaStyle,
    voiceStyle: BUILT_IN_CHARACTERS.DEALER.voice.style,
    traits: BUILT_IN_CHARACTERS.DEALER.traits,
    catchphrases: BUILT_IN_CHARACTERS.DEALER.voice.catchphrases,
  },
  BULL: {
    name: BUILT_IN_CHARACTERS.BULL.name,
    voice: BUILT_IN_CHARACTERS.BULL.voice.voiceId,
    style: BUILT_IN_CHARACTERS.BULL.voice.personaStyle,
    voiceStyle: BUILT_IN_CHARACTERS.BULL.voice.style,
    traits: BUILT_IN_CHARACTERS.BULL.traits,
    catchphrases: BUILT_IN_CHARACTERS.BULL.voice.catchphrases,
  },
  BEAR: {
    name: BUILT_IN_CHARACTERS.BEAR.name,
    voice: BUILT_IN_CHARACTERS.BEAR.voice.voiceId,
    style: BUILT_IN_CHARACTERS.BEAR.voice.personaStyle,
    voiceStyle: BUILT_IN_CHARACTERS.BEAR.voice.style,
    traits: BUILT_IN_CHARACTERS.BEAR.traits,
    catchphrases: BUILT_IN_CHARACTERS.BEAR.voice.catchphrases,
  },
  WHALE: {
    name: BUILT_IN_CHARACTERS.WHALE.name,
    voice: BUILT_IN_CHARACTERS.WHALE.voice.voiceId,
    style: BUILT_IN_CHARACTERS.WHALE.voice.personaStyle,
    voiceStyle: BUILT_IN_CHARACTERS.WHALE.voice.style,
    traits: BUILT_IN_CHARACTERS.WHALE.traits,
    catchphrases: BUILT_IN_CHARACTERS.WHALE.voice.catchphrases,
  },
  ROOKIE: {
    name: BUILT_IN_CHARACTERS.ROOKIE.name,
    voice: BUILT_IN_CHARACTERS.ROOKIE.voice.voiceId,
    style: BUILT_IN_CHARACTERS.ROOKIE.voice.personaStyle,
    voiceStyle: BUILT_IN_CHARACTERS.ROOKIE.voice.style,
    traits: BUILT_IN_CHARACTERS.ROOKIE.traits,
    catchphrases: BUILT_IN_CHARACTERS.ROOKIE.voice.catchphrases,
  },
};

export class ElevenLabsService {
  private audioCache: Map<string, string> = new Map();
  private isPlaying = false;
  private audioContext: AudioContext | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private activeVoiceId: string | null = null;
  private readonly isBrowser: boolean;
  private readonly supportsAudioContext: boolean;
  private readonly supportsSpeechSynthesis: boolean;
  private voiceProxyEnabled: boolean;
  private masterVolume = 0.7;

  constructor() {
    this.isBrowser = typeof window !== 'undefined';
    const globalWindow = this.isBrowser ? (window as any) : undefined;
    this.supportsAudioContext = Boolean(
      globalWindow?.AudioContext || globalWindow?.webkitAudioContext
    );
    this.supportsSpeechSynthesis = Boolean(
      this.isBrowser &&
      'speechSynthesis' in window &&
      typeof (window as any).SpeechSynthesisUtterance !== 'undefined'
    );
    this.voiceProxyEnabled = true;

    if (this.supportsAudioContext) {
      const AudioCtx = globalWindow.AudioContext || globalWindow.webkitAudioContext;
      this.audioContext = new AudioCtx();
      this.initializeGainNode();
    }
  }

  setVolume(volume: number) {
    const clamped = Math.min(1, Math.max(0, volume));
    this.masterVolume = clamped;

    if (!this.gainNode) {
      this.initializeGainNode();
    }

    if (this.gainNode) {
      const ctx = this.gainNode.context;
      if (typeof this.gainNode.gain.setTargetAtTime === 'function') {
        this.gainNode.gain.setTargetAtTime(clamped, ctx.currentTime, 0.01);
      } else {
        this.gainNode.gain.value = clamped;
      }
    }
  }

  /**
   * Generate speech from text using ElevenLabs API
   */
  async generateSpeech(
    text: string,
    voiceId: string = CHARACTER_VOICES.DEALER,
    style: VoiceStyle = DEFAULT_VOICE_STYLE
  ): Promise<ArrayBuffer> {
    if (!this.voiceProxyEnabled) {
      throw new Error('Voice proxy unavailable');
    }

    if (typeof fetch !== 'function') {
      throw new Error('Fetch API unavailable in this environment');
    }

    const normalizedText = text?.trim();
    if (!normalizedText) {
      throw new Error('Text is required for speech synthesis');
    }

    const cacheKey = `${voiceId}-${style}-${normalizedText}`;
    if (this.audioCache.has(cacheKey)) {
      const cached = this.audioCache.get(cacheKey)!;
      return this.base64ToArrayBuffer(cached);
    }

    const response = await fetch(VOICE_PROXY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({
        text: normalizedText,
        voiceId,
        style,
      }),
    });

    if (!response.ok) {
      if (response.status === 503) {
        this.voiceProxyEnabled = false;
      }
      throw new Error(`Voice proxy error: ${response.statusText}`);
    }

    const audioData = await response.arrayBuffer();
    this.audioCache.set(cacheKey, this.arrayBufferToBase64(audioData));

    return audioData;
  }

  /**
   * Play speech audio
   */
  async playSpeech(
    text: string,
    voiceId: string = CHARACTER_VOICES.DEALER,
    style: VoiceStyle = DEFAULT_VOICE_STYLE
  ): Promise<void> {
    if (!this.isBrowser) {
      // In SSR/tests we simply log the dialogue so it can be asserted
      console.info(`[voice disabled] ${text}`);
      return;
    }

    if (!this.supportsAudioContext) {
      this.activeVoiceId = voiceId;
      try {
        await this.speakWithFallback(text);
      } finally {
        this.activeVoiceId = null;
      }
      return;
    }

    this.activeVoiceId = voiceId;
    try {
      const audioData = await this.generateSpeech(text, voiceId, style);
      const audioContext = this.ensureAudioContext();

      if (!audioContext) {
        await this.speakWithFallback(text);
        return;
      }

      const audioBuffer = await audioContext.decodeAudioData(audioData.slice(0));

      await this.playAudioBuffer(audioContext, audioBuffer);
    } catch (error) {
      console.error('Error playing speech:', error);
      await this.speakWithFallback(text);
    } finally {
      this.activeVoiceId = null;
    }
  }

  /**
   * Play character catchphrase
   */
  async playCharacterCatchphrase(characterType: keyof typeof CHARACTER_PERSONALITIES): Promise<void> {
    const character = CHARACTER_PERSONALITIES[characterType];
    const phrase = character.catchphrases[Math.floor(Math.random() * character.catchphrases.length)];

    await this.playSpeech(phrase, character.voice, character.voiceStyle);
  }

  /**
   * Generate contextual dialogue based on game events
   */
  getContextualDialogue(event: string, value?: any): string {
    const dialogues: Record<string, string[]> = {
      'game.start': [
        "Welcome to the trading floor!",
        "Let the games begin!",
        "Markets are open, place your trades!",
      ],
      'round.start': [
        `Round ${value} begins now!`,
        `Starting round ${value}. Good luck, traders!`,
        `Round ${value} - may the best trader win!`,
      ],
      'card.dealt': [
        "Cards have been dealt!",
        "Check your cards, traders!",
        "Your hand is ready!",
      ],
      'trade.placed': [
        `Trade placed for ${value} shares!`,
        `${value} shares are on the table!`,
        `Interesting move with ${value} shares!`,
      ],
      'round.reveal': [
        "Revealing the market value!",
        "Time to see who wins!",
        "The moment of truth!",
      ],
      'game.win': [
        `Congratulations! ${value} wins the game!`,
        `Victory goes to ${value}!`,
        `${value} has conquered the market!`,
      ],
      'game.lose': [
        `Better luck next time, ${value}!`,
        `${value}, the market wasn't in your favor today!`,
        `Don't give up, ${value}! Try again!`,
      ],
    };

    const options = dialogues[event] || ["Something interesting happened!"];
    return options[Math.floor(Math.random() * options.length)];
  }

  /**
   * Play game event sound with voice
   */
  async announceGameEvent(
    event: string,
    value?: any,
    characterType: keyof typeof CHARACTER_PERSONALITIES = 'DEALER'
  ): Promise<void> {
    const dialogue = this.getContextualDialogue(event, value);
    const character = CHARACTER_PERSONALITIES[characterType];

    await this.playSpeech(dialogue, character.voice, DEFAULT_VOICE_STYLE);
  }

  /**
   * Queue multiple voice lines to play in sequence
   */
  async queueDialogue(dialogues: Array<{text: string, character: keyof typeof CHARACTER_PERSONALITIES, delay?: number}>): Promise<void> {
    for (const dialogue of dialogues) {
      const character = CHARACTER_PERSONALITIES[dialogue.character];
      await this.playSpeech(dialogue.text, character.voice, DEFAULT_VOICE_STYLE);

      if (dialogue.delay) {
        await new Promise(resolve => setTimeout(resolve, dialogue.delay));
      }
    }
  }

  /**
   * Stop current audio playback
   */
  stopSpeech(): void {
    if (this.supportsSpeechSynthesis) {
      window.speechSynthesis.cancel();
    }

    if (this.currentSource) {
      this.currentSource.stop();
      this.currentSource = null;
      this.isPlaying = false;
      this.activeVoiceId = null;
    }
  }

  /**
   * Real-time speech amplitude in [0, 1] for 3D avatar lip-sync (issue #51).
   * When `voiceId` is passed, returns 0 unless that voice is currently speaking.
   */
  getSpeechLevel(voiceId?: string): number {
    if (!this.isPlaying) return 0;
    if (voiceId && this.activeVoiceId && this.activeVoiceId !== voiceId) return 0;

    if (this.analyserNode && this.analyserData) {
      this.analyserNode.getByteTimeDomainData(this.analyserData);
      let sumSq = 0;
      for (let i = 0; i < this.analyserData.length; i += 1) {
        const centered = (this.analyserData[i] - 128) / 128;
        sumSq += centered * centered;
      }
      const rms = Math.sqrt(sumSq / this.analyserData.length);
      return Math.min(1, rms * 3.2);
    }

    // Gentle synthetic speech cadence during browser speechSynthesis fallback
    return 0.25 + 0.35 * Math.abs(Math.sin(Date.now() / 110));
  }

  getActiveVoiceId(): string | null {
    return this.isPlaying ? this.activeVoiceId : null;
  }

  /**
   * Helper: Play audio buffer
   */
  private async playAudioBuffer(audioContext: AudioContext, audioBuffer: AudioBuffer): Promise<void> {
    return new Promise((resolve) => {
      this.currentSource = audioContext.createBufferSource();
      this.currentSource.buffer = audioBuffer;
      const destination = this.ensureGainNode(audioContext);
      this.currentSource.connect(destination ?? audioContext.destination);

      this.currentSource.onended = () => {
        this.isPlaying = false;
        this.currentSource = null;
        resolve();
      };

      this.isPlaying = true;
      this.currentSource.start();
    });
  }

  /**
   * Helper: Convert ArrayBuffer to Base64
   */
  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    bytes.forEach(byte => binary += String.fromCharCode(byte));
    return btoa(binary);
  }

  /**
   * Helper: Convert Base64 to ArrayBuffer
   */
  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  /**
   * Helper: lazily initialise audio context
   */
  private ensureAudioContext(): AudioContext | null {
    if (!this.supportsAudioContext) {
      return null;
    }

    if (!this.audioContext) {
      const globalWindow = window as any;
      const AudioCtx = globalWindow.AudioContext || globalWindow.webkitAudioContext;
      this.audioContext = new AudioCtx();
      this.initializeGainNode();
    }

    return this.audioContext;
  }

  private ensureGainNode(audioContext: AudioContext): GainNode | null {
    if (!this.gainNode) {
      this.gainNode = audioContext.createGain();
      this.gainNode.gain.value = this.masterVolume;
      if (typeof audioContext.createAnalyser === 'function') {
        this.analyserNode = audioContext.createAnalyser();
        this.analyserNode.fftSize = 256;
        this.analyserNode.smoothingTimeConstant = 0.65;
        this.analyserData = new Uint8Array(new ArrayBuffer(this.analyserNode.fftSize));
        this.gainNode.connect(this.analyserNode);
        this.analyserNode.connect(audioContext.destination);
      } else {
        this.gainNode.connect(audioContext.destination);
      }
    }
    return this.gainNode;
  }

  private initializeGainNode() {
    if (!this.audioContext || !this.supportsAudioContext) {
      return;
    }
    this.ensureGainNode(this.audioContext);
  }

  /**
   * Helper: speech synthesis fallback for when ElevenLabs is unavailable
   */
  private async speakWithFallback(text: string): Promise<void> {
    if (!this.isBrowser) {
      return;
    }

    if (this.supportsSpeechSynthesis) {
      await new Promise<void>((resolve) => {
        const utterance = new SpeechSynthesisUtterance(text);
        this.isPlaying = true;
        utterance.onend = () => {
          this.isPlaying = false;
          resolve();
        };
        utterance.onerror = () => {
          this.isPlaying = false;
          resolve();
        };
        window.speechSynthesis.speak(utterance);
      });
      return;
    }

    console.info(`[voice] ${text}`);
  }

  /**
   * Preload common phrases for better performance
   */
  async preloadCommonPhrases(): Promise<void> {
    if (!this.voiceProxyEnabled || !this.supportsAudioContext) {
      return;
    }

    const commonPhrases = [
      { text: "Welcome to the trading floor!", voice: CHARACTER_VOICES.DEALER },
      { text: "Place your bets!", voice: CHARACTER_VOICES.DEALER },
      { text: "To the moon!", voice: CHARACTER_VOICES.BULL },
      { text: "The crash is coming!", voice: CHARACTER_VOICES.BEAR },
    ];

    await Promise.all(
      commonPhrases.map(phrase =>
        this.generateSpeech(phrase.text, phrase.voice, DEFAULT_VOICE_STYLE).catch(console.error)
      )
    );
  }
}

// Export singleton instance
export const voiceService = new ElevenLabsService();
