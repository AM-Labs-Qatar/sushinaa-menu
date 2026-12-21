/**
 * Per-device Live orders sound settings. Like the mute ('sushinaa-order-sound')
 * and auto-print keys, they live in this tablet's localStorage, not in the CMS.
 * Bad, missing or old values fall back to the defaults: the original sounds at full volume.
 */
export const ORDER_SOUND_EVENTS = ['newOrder', 'arrived', 'amended'] as const;
export type OrderSoundEvent = (typeof ORDER_SOUND_EVENTS)[number];

/** 'original' is each event's bundled WAV; the rest are Web Audio alerts (order-sound.ts). */
export const ORDER_SOUND_CHOICES = ['original', 'bell', 'ping', 'beeps'] as const;
export type OrderSoundChoice = (typeof ORDER_SOUND_CHOICES)[number];

export type OrderSoundSettings = {
  /** Whole percent, 0–100. */
  volume: number;
  sounds: Record<OrderSoundEvent, OrderSoundChoice>;
};

export const ORDER_SOUND_SETTINGS_KEY = 'sushinaa-order-sound-settings';

export const DEFAULT_ORDER_SOUND_SETTINGS: OrderSoundSettings = Object.freeze({
  volume: 100,
  sounds: Object.freeze({ newOrder: 'original', arrived: 'original', amended: 'original' }),
}) as OrderSoundSettings;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export function clampVolumePercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_ORDER_SOUND_SETTINGS.volume;
  return Math.round(Math.min(100, Math.max(0, value)));
}

/** Audio element volume and Web Audio gain, 0–1. */
export function volumeLevel(percent: number): number {
  return clampVolumePercent(percent) / 100;
}

function isChoice(value: unknown): value is OrderSoundChoice {
  return (ORDER_SOUND_CHOICES as readonly unknown[]).includes(value);
}

export function parseOrderSoundSettings(raw: string | null | undefined): OrderSoundSettings {
  let value: unknown;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  const saved = value && typeof value === 'object' ? (value as { volume?: unknown; sounds?: unknown }) : {};
  const sounds = saved.sounds && typeof saved.sounds === 'object' ? (saved.sounds as Record<string, unknown>) : {};
  return {
    volume: clampVolumePercent(saved.volume),
    sounds: {
      newOrder: isChoice(sounds.newOrder) ? sounds.newOrder : 'original',
      arrived: isChoice(sounds.arrived) ? sounds.arrived : 'original',
      amended: isChoice(sounds.amended) ? sounds.amended : 'original',
    },
  };
}

// Private browsing and locked-down tablets can throw on any localStorage access.
function deviceStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readOrderSoundSettings(storage: Storage | null = deviceStorage()): OrderSoundSettings {
  try {
    return parseOrderSoundSettings(storage?.getItem(ORDER_SOUND_SETTINGS_KEY));
  } catch {
    return parseOrderSoundSettings(null);
  }
}

export function writeOrderSoundSettings(settings: OrderSoundSettings, storage: Storage | null = deviceStorage()): void {
  const clean = parseOrderSoundSettings(JSON.stringify(settings));
  try {
    storage?.setItem(ORDER_SOUND_SETTINGS_KEY, JSON.stringify(clean));
  } catch {
    /* Optional preference. */
  }
}
