import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ORDER_SOUND_SETTINGS,
  ORDER_SOUND_SETTINGS_KEY,
  clampVolumePercent,
  parseOrderSoundSettings,
  readOrderSoundSettings,
  volumeLevel,
  writeOrderSoundSettings,
} from "../src/components/admin/order-sound-settings";

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

test("defaults are voice alerts for every event at full volume", () => {
  assert.deepEqual(DEFAULT_ORDER_SOUND_SETTINGS, {
    volume: 100,
    sounds: { newOrder: "voice", arrived: "voice", amended: "voice" },
  });
  assert.deepEqual(
    readOrderSoundSettings(memoryStorage()),
    DEFAULT_ORDER_SOUND_SETTINGS,
  );
});

test("a saved choice and volume survive a write and a read (a reload)", () => {
  const storage = memoryStorage();
  writeOrderSoundSettings(
    {
      volume: 35,
      sounds: { newOrder: "bell", arrived: "original", amended: "beeps" },
    },
    storage,
  );
  assert.deepEqual(JSON.parse(storage.data.get(ORDER_SOUND_SETTINGS_KEY)!), {
    volume: 35,
    sounds: { newOrder: "bell", arrived: "original", amended: "beeps" },
  });
  assert.deepEqual(readOrderSoundSettings(storage), {
    volume: 35,
    sounds: { newOrder: "bell", arrived: "original", amended: "beeps" },
  });
});

test("corrupt, missing or out-of-range values fall back field by field and never throw", () => {
  for (const raw of [
    null,
    undefined,
    "",
    "not json",
    "{",
    "[]",
    "42",
    "null",
    '"bell"',
    '{"sounds":7}',
  ]) {
    assert.deepEqual(
      parseOrderSoundSettings(raw),
      DEFAULT_ORDER_SOUND_SETTINGS,
      String(raw),
    );
  }
  assert.deepEqual(
    parseOrderSoundSettings(
      '{"volume":250,"sounds":{"newOrder":"siren","arrived":"ping","amended":null}}',
    ),
    {
      volume: 100,
      sounds: { newOrder: "voice", arrived: "ping", amended: "voice" },
    },
  );
  assert.equal(parseOrderSoundSettings('{"volume":-3}').volume, 0);
  assert.equal(parseOrderSoundSettings('{"volume":"50"}').volume, 100);
  assert.equal(parseOrderSoundSettings('{"volume":42.6}').volume, 43);
  assert.equal(parseOrderSoundSettings('{"volume":null}').volume, 100);
});

test("volume clamps to 0–100 percent and 0–1 for audio", () => {
  assert.equal(clampVolumePercent(Number.NaN), 100);
  assert.equal(clampVolumePercent(Infinity), 100);
  assert.equal(clampVolumePercent(-Infinity), 100);
  assert.equal(clampVolumePercent(150), 100);
  assert.equal(clampVolumePercent(-1), 0);
  assert.equal(volumeLevel(55), 0.55);
  assert.equal(volumeLevel(500), 1);
  assert.equal(volumeLevel(-20), 0);
});

test("storage that throws (private browsing, locked tablets) is safe both ways", () => {
  const broken = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.deepEqual(
    readOrderSoundSettings(broken),
    DEFAULT_ORDER_SOUND_SETTINGS,
  );
  assert.doesNotThrow(() =>
    writeOrderSoundSettings(DEFAULT_ORDER_SOUND_SETTINGS, broken),
  );
});

test("on the server (no window) reads give defaults and writes do nothing", () => {
  assert.equal(typeof window, "undefined");
  assert.deepEqual(readOrderSoundSettings(), DEFAULT_ORDER_SOUND_SETTINGS);
  assert.doesNotThrow(() =>
    writeOrderSoundSettings({
      volume: 10,
      sounds: DEFAULT_ORDER_SOUND_SETTINGS.sounds,
    }),
  );
});

test("the old mute key is untouched by the new settings key", () => {
  assert.notEqual(ORDER_SOUND_SETTINGS_KEY, "sushinaa-order-sound");
});

test("a saved choice from before voice existed is kept, never overwritten by the new default", () => {
  const saved =
    '{"volume":70,"sounds":{"newOrder":"original","arrived":"ping","amended":"bell"}}';
  const storage = memoryStorage({ [ORDER_SOUND_SETTINGS_KEY]: saved });
  assert.deepEqual(readOrderSoundSettings(storage), {
    volume: 70,
    sounds: { newOrder: "original", arrived: "ping", amended: "bell" },
  });
  assert.equal(
    storage.data.get(ORDER_SOUND_SETTINGS_KEY),
    saved,
    "reading never rewrites storage",
  );
  assert.deepEqual(
    parseOrderSoundSettings('{"sounds":{"newOrder":"beeps"}}').sounds,
    { newOrder: "beeps", arrived: "voice", amended: "voice" },
  );
  assert.deepEqual(
    parseOrderSoundSettings(
      '{"sounds":{"newOrder":"voice","arrived":"original"}}',
    ).sounds,
    { newOrder: "voice", arrived: "original", amended: "voice" },
  );
});
