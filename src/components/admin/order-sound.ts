import {
  DEFAULT_ORDER_SOUND_SETTINGS,
  ORDER_SOUND_EVENTS,
  volumeLevel,
  type OrderSoundChoice,
  type OrderSoundEvent,
  type OrderSoundSettings,
} from "./order-sound-settings";

export type AudioClip = {
  paused: boolean;
  muted: boolean;
  volume: number;
  currentTime: number;
  play(): Promise<void>;
  pause(): void;
  addEventListener?(type: "ended", listener: () => void): void;
  removeEventListener?(type: "ended", listener: () => void): void;
};

export type OrderSoundClips = Record<OrderSoundEvent, AudioClip>;

/** New order plays 3 times so the kitchen hears it clearly. */
export const NEW_ORDER_CHIME_PLAYS = 3;

export type OrderSoundController = {
  unlock(): void;
  playNewOrder(): void;
  playArrived(): void;
  playAmended(): void;
  /** Plays one event's chosen sound once at the chosen volume, even when alerts are muted. Stops any other sound first. */
  preview(event: OrderSoundEvent): void;
  /** Stops whatever is sounding (used when alerts are muted). */
  stop(): void;
  dispose(): void;
};

export type SynthSound = Exclude<OrderSoundChoice, "original" | "voice">;
type Tone = {
  at: number;
  freq: number;
  dur: number;
  wave: OscillatorType;
  peak: number;
};

/**
 * Sharper alerts in the 1–2 kHz range, where speech and kitchen noise are quieter.
 * Each tone fades in over 5ms and decays exponentially, so nothing clicks.
 * Peaks are kept low enough that overlapping tones never add up past 1 (no clipping).
 */
export const SYNTH_SOUNDS: Record<
  SynthSound,
  { tones: Tone[]; length: number }
> = {
  // Two bright bell strikes: a fundamental, its octave and an inharmonic partial.
  bell: {
    length: 1.25,
    tones: [0, 0.32].flatMap((at) => [
      { at, freq: 1318.5, dur: 0.9, wave: "sine" as const, peak: 0.42 },
      { at, freq: 2637, dur: 0.6, wave: "sine" as const, peak: 0.16 },
      { at, freq: 3639, dur: 0.35, wave: "sine" as const, peak: 0.08 },
    ]),
  },
  // Three short, high pings with a lower body.
  ping: {
    length: 0.7,
    tones: [0, 0.22, 0.44].flatMap((at) => [
      { at, freq: 2093, dur: 0.18, wave: "triangle" as const, peak: 0.5 },
      { at, freq: 1046.5, dur: 0.18, wave: "sine" as const, peak: 0.2 },
    ]),
  },
  // Four fast alternating beeps, like a kitchen timer.
  beeps: {
    length: 0.66,
    tones: [0, 0.16, 0.32, 0.48].map((at, i) => ({
      at,
      freq: i % 2 ? 1318.5 : 1760,
      dur: 0.12,
      wave: "square" as const,
      peak: 0.22,
    })),
  },
};
const REPEAT_GAP = 0.35;
// A resume that only succeeds on a later tap must not play an old alert.
const STALE_AFTER_MS = 1500;

/** The Web Audio surface the synth uses (a real AudioContext in the browser, a fake in tests). */
export type AudioContextLike = {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  close?(): Promise<void>;
  createGain(): {
    gain: {
      value: number;
      setValueAtTime(v: number, t: number): unknown;
      linearRampToValueAtTime(v: number, t: number): unknown;
      exponentialRampToValueAtTime(v: number, t: number): unknown;
    };
    connect(node: unknown): unknown;
    disconnect(): void;
  };
  createOscillator(): {
    type: OscillatorType;
    frequency: { value: number };
    connect(node: unknown): unknown;
    start(t: number): void;
    stop(t?: number): void;
  };
};

export type SynthPlayer = {
  unlock(): void;
  /** False when Web Audio is unavailable, so the caller can fall back to the original clip. */
  play(sound: SynthSound, volume: number, repeats: number): boolean;
  stop(): void;
  /** Stops and closes the audio context. */
  dispose(): void;
};

export function browserAudioContext(): AudioContextLike | null {
  if (typeof window === "undefined") return null;
  const Context =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  try {
    return Context ? (new Context() as unknown as AudioContextLike) : null;
  } catch {
    return null;
  }
}

/** Plays one synth alert at a time; a new one replaces the last. */
export function createSynthPlayer(
  createContext: () => AudioContextLike | null = browserAudioContext,
  now: () => number = () => Date.now(),
): SynthPlayer {
  let ctx: AudioContextLike | null | undefined;
  let voices: { stop(t?: number): void }[] = [];
  let master: { disconnect(): void } | null = null;
  let generation = 0;

  const context = () => {
    if (ctx === undefined) ctx = createContext();
    return ctx;
  };
  const resume = (audio: AudioContextLike) =>
    audio.state === "running" ? Promise.resolve() : audio.resume();
  const stop = () => {
    generation += 1;
    for (const voice of voices) {
      try {
        voice.stop();
      } catch {
        /* Already stopped. */
      }
    }
    voices = [];
    master?.disconnect();
    master = null;
  };

  const schedule = (
    audio: AudioContextLike,
    sound: SynthSound,
    volume: number,
    repeats: number,
  ) => {
    const { tones, length } = SYNTH_SOUNDS[sound];
    const out = audio.createGain();
    out.gain.value = Math.min(1, Math.max(0, volume));
    out.connect(audio.destination);
    master = out;
    const start = audio.currentTime + 0.02;
    for (let round = 0; round < Math.max(1, repeats); round += 1) {
      const offset = start + round * (length + REPEAT_GAP);
      for (const tone of tones) {
        const at = offset + tone.at;
        const osc = audio.createOscillator();
        const env = audio.createGain();
        osc.type = tone.wave;
        osc.frequency.value = tone.freq;
        env.gain.setValueAtTime(0, at);
        env.gain.linearRampToValueAtTime(tone.peak, at + 0.005);
        env.gain.exponentialRampToValueAtTime(0.0001, at + tone.dur);
        osc.connect(env);
        env.connect(out);
        osc.start(at);
        osc.stop(at + tone.dur + 0.02);
        voices.push(osc);
      }
    }
  };

  return {
    unlock() {
      const audio = context();
      if (audio) void resume(audio).catch(() => {});
    },
    play(sound, volume, repeats) {
      const audio = context();
      if (!audio) return false;
      stop();
      const ticket = generation;
      const asked = now();
      if (audio.state === "running") {
        schedule(audio, sound, volume, repeats);
        return true;
      }
      void resume(audio)
        .then(() => {
          if (ticket === generation && now() - asked < STALE_AFTER_MS)
            schedule(audio, sound, volume, repeats);
        })
        .catch(() => {});
      return true;
    },
    stop,
    dispose() {
      stop();
      if (ctx) void ctx.close?.().catch(() => {});
      ctx = null;
    },
  };
}

export type OrderSoundOptions = {
  /** Read at play time, so a change on the settings panel applies to the next alert. */
  settings?: () => OrderSoundSettings;
  synth?: SynthPlayer;
  /** The spoken MP3s for 'voice'. Without them, 'voice' plays the classic clip. */
  voice?: OrderSoundClips;
  /** Injected in tests; the browser's timers by default. */
  timers?: {
    set(run: () => void, ms: number): unknown;
    clear(id: unknown): void;
  };
};

/** Pause between repeats of a clip, counted from its 'ended' event, so repeats never overlap. */
export const REPEAT_GAP_MS = 600;

/**
 * One owner for kitchen alert playback. Each event plays this tablet's chosen sound
 * (order-sound-settings.ts) at its chosen volume; the default is the voice alert:
 * - New order: plays 3 times. Each repeat waits for the clip's 'ended' event plus a short gap,
 *   so a 3.4s voice clip never cuts into or overlaps itself.
 * - Customer arrived and order amended: play once.
 * Only one alert sounds at a time: a new alert, a preview, stop() or dispose() stops the last one,
 * resets it to the start and clears its pending repeat and 'ended' listener.
 */
export function createOrderSoundController(
  clips: OrderSoundClips,
  options: OrderSoundOptions = {},
): OrderSoundController {
  const settings = options.settings ?? (() => DEFAULT_ORDER_SOUND_SETTINGS);
  const { synth, voice } = options;
  const timers = options.timers ?? {
    set: (run: () => void, ms: number) => setTimeout(run, ms),
    clear: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  const allClips = [
    ...ORDER_SOUND_EVENTS.map((event) => clips[event]),
    ...(voice ? ORDER_SOUND_EVENTS.map((event) => voice[event]) : []),
  ];
  // The clip now sounding, with what it takes to stop it.
  let current: {
    clip: AudioClip;
    onEnded: () => void;
    timer?: unknown;
  } | null = null;

  const stop = () => {
    if (current) {
      const { clip, onEnded, timer } = current;
      current = null;
      if (timer !== undefined) timers.clear(timer);
      clip.removeEventListener?.("ended", onEnded);
      clip.pause();
      clip.currentTime = 0;
    }
    synth?.stop();
  };

  const playClip = (
    clip: AudioClip,
    level: number,
    plays: number,
    gap: number,
    fallback?: AudioClip,
  ) => {
    let remaining = plays - 1;
    const entry: { clip: AudioClip; onEnded: () => void; timer?: unknown } = {
      clip,
      onEnded: () => {},
    };
    const start = () => {
      entry.timer = undefined;
      clip.currentTime = 0;
      void clip.play().catch(() => {
        if (current !== entry) return;
        stop();
        // A voice clip that cannot load or play falls back to the classic clip once.
        if (fallback) playClip(fallback, level, plays, 0);
      });
    };
    entry.onEnded = () => {
      if (current !== entry || remaining <= 0) {
        if (current === entry) {
          clip.removeEventListener?.("ended", entry.onEnded);
          current = null;
        }
        return;
      }
      remaining -= 1;
      if (gap > 0) entry.timer = timers.set(start, gap);
      else start();
    };
    clip.volume = level;
    clip.addEventListener?.("ended", entry.onEnded);
    current = entry;
    start();
  };

  const play = (event: OrderSoundEvent, plays: number) => {
    stop();
    const { volume, sounds } = settings();
    const level = volumeLevel(volume);
    const choice = sounds[event];
    if (choice === "voice" && voice)
      return playClip(voice[event], level, plays, REPEAT_GAP_MS, clips[event]);
    if (
      choice !== "original" &&
      choice !== "voice" &&
      synth?.play(choice, level, plays)
    )
      return;
    playClip(clips[event], level, plays, 0);
  };

  return {
    unlock() {
      for (const clip of allClips) {
        if (!clip.paused) continue;
        clip.muted = true;
        void clip
          .play()
          .then(() => {
            if (current?.clip === clip) return;
            clip.pause();
            clip.currentTime = 0;
          })
          .catch(() => {})
          .finally(() => {
            clip.muted = false;
          });
      }
      if (
        ORDER_SOUND_EVENTS.some(
          (event) => !["original", "voice"].includes(settings().sounds[event]),
        )
      )
        synth?.unlock();
    },
    playNewOrder() {
      play("newOrder", NEW_ORDER_CHIME_PLAYS);
    },
    playArrived() {
      play("arrived", 1);
    },
    playAmended() {
      play("amended", 1);
    },
    preview(event) {
      play(event, 1);
    },
    stop,
    dispose() {
      stop();
      synth?.dispose();
    },
  };
}
