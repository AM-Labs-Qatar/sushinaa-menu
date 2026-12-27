import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createOrderSoundController,
  createSynthPlayer,
  NEW_ORDER_CHIME_PLAYS,
  REPEAT_GAP_MS,
  SYNTH_SOUNDS,
  type AudioClip,
  type AudioContextLike,
  type SynthPlayer,
  type SynthSound,
} from "../src/components/admin/order-sound";
import {
  DEFAULT_ORDER_SOUND_SETTINGS,
  type OrderSoundSettings,
} from "../src/components/admin/order-sound-settings";

function fakeClip() {
  const listeners = new Set<() => void>();
  let plays = 0;
  let pauses = 0;
  const clip: AudioClip & {
    plays: () => number;
    pauses: () => number;
    finish: () => void;
  } = {
    paused: true,
    muted: false,
    volume: 1,
    currentTime: 0,
    async play() {
      plays += 1;
      clip.paused = false;
    },
    pause() {
      pauses += 1;
      clip.paused = true;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    plays: () => plays,
    pauses: () => pauses,
    finish: () => {
      clip.paused = true;
      for (const listener of [...listeners]) listener();
    },
  };
  return clip;
}

test("new-order chime replays twice (3 plays total) and stops cleanly", () => {
  const newOrder = fakeClip();
  const arrived = fakeClip();
  const amended = fakeClip();
  const ctrl = createOrderSoundController({ newOrder, arrived, amended });

  ctrl.playNewOrder();
  assert.equal(newOrder.plays(), 1);
  newOrder.finish();
  assert.equal(newOrder.plays(), 2);
  newOrder.finish();
  assert.equal(newOrder.plays(), NEW_ORDER_CHIME_PLAYS);
  newOrder.finish();
  assert.equal(newOrder.plays(), NEW_ORDER_CHIME_PLAYS);
  assert.equal(amended.plays(), 0);
  assert.equal(arrived.plays(), 0);

  ctrl.dispose();
});

test("amended ringtone plays once per edit and dispose cancels further replays", () => {
  const newOrder = fakeClip();
  const arrived = fakeClip();
  const amended = fakeClip();
  const ctrl = createOrderSoundController({ newOrder, arrived, amended });

  ctrl.playAmended();
  assert.equal(amended.plays(), 1);
  amended.finish();
  assert.equal(amended.plays(), 1);

  ctrl.playNewOrder();
  assert.equal(newOrder.plays(), 1);
  ctrl.dispose();
  newOrder.finish();
  assert.equal(newOrder.plays(), 1);
});

test("amended ringtone WAV asset ships in public/ and is ~4.6 seconds", () => {
  const buf = readFileSync("public/order-amended-ringtone.wav");
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WAVE");
  const sampleRate = buf.readUInt32LE(24);
  const byteRate = buf.readUInt32LE(28);
  const dataSize = buf.readUInt32LE(40);
  const duration = dataSize / byteRate;
  assert.ok(sampleRate >= 22050, `unexpected sample rate ${sampleRate}`);
  assert.ok(
    duration >= 4.0 && duration <= 5.5,
    `expected ~4.6s ringtone, got ${duration.toFixed(2)}s`,
  );
});

function fakeSynth(available = true) {
  const calls: { sound: SynthSound; volume: number; repeats: number }[] = [];
  let stops = 0;
  let unlocks = 0;
  let disposed = false;
  const synth: SynthPlayer = {
    unlock() {
      unlocks += 1;
    },
    play(sound, volume, repeats) {
      if (!available) return false;
      calls.push({ sound, volume, repeats });
      return true;
    },
    stop() {
      stops += 1;
    },
    dispose() {
      disposed = true;
    },
  };
  return {
    synth,
    calls,
    stops: () => stops,
    unlocks: () => unlocks,
    disposed: () => disposed,
  };
}

const settingsOf = (
  patch: Partial<OrderSoundSettings["sounds"]>,
  volume = 100,
): OrderSoundSettings => ({
  volume,
  sounds: { ...DEFAULT_ORDER_SOUND_SETTINGS.sounds, ...patch },
});

test("without voice clips the default plays the classic WAVs at full volume", () => {
  const clips = {
    newOrder: fakeClip(),
    arrived: fakeClip(),
    amended: fakeClip(),
  };
  const synth = fakeSynth();
  const ctrl = createOrderSoundController(clips, { synth: synth.synth });
  ctrl.playArrived();
  ctrl.playAmended();
  ctrl.playNewOrder();
  assert.deepEqual(
    [clips.newOrder.plays(), clips.arrived.plays(), clips.amended.plays()],
    [1, 1, 1],
  );
  assert.deepEqual(
    [clips.newOrder.volume, clips.arrived.volume, clips.amended.volume],
    [1, 1, 1],
  );
  assert.equal(synth.calls.length, 0);
  ctrl.unlock();
  assert.equal(
    synth.unlocks(),
    0,
    "no audio context is opened while every event uses its WAV",
  );
  ctrl.dispose();
});

test("each event plays its own chosen sound at the chosen volume, read at play time", () => {
  const clips = {
    newOrder: fakeClip(),
    arrived: fakeClip(),
    amended: fakeClip(),
  };
  const synth = fakeSynth();
  let current = settingsOf({ arrived: "bell", amended: "beeps" }, 40);
  const ctrl = createOrderSoundController(clips, {
    synth: synth.synth,
    settings: () => current,
  });

  ctrl.playArrived();
  ctrl.playAmended();
  ctrl.playNewOrder();
  assert.deepEqual(synth.calls, [
    { sound: "bell", volume: 0.4, repeats: 1 },
    { sound: "beeps", volume: 0.4, repeats: 1 },
  ]);
  assert.equal(clips.arrived.plays(), 0);
  assert.equal(clips.amended.plays(), 0);
  assert.equal(clips.newOrder.plays(), 1);
  assert.equal(clips.newOrder.volume, 0.4);

  current = settingsOf({ newOrder: "ping" }, 75);
  ctrl.playNewOrder();
  assert.deepEqual(synth.calls.at(-1), {
    sound: "ping",
    volume: 0.75,
    repeats: NEW_ORDER_CHIME_PLAYS,
  });
  ctrl.unlock();
  assert.equal(
    synth.unlocks(),
    1,
    "a synth choice unlocks Web Audio on the first tap",
  );
  ctrl.dispose();
  assert.equal(synth.disposed(), true);
});

test("out-of-range volume from a bad caller is clamped for the audio element", () => {
  const clips = {
    newOrder: fakeClip(),
    arrived: fakeClip(),
    amended: fakeClip(),
  };
  const ctrl = createOrderSoundController(clips, {
    settings: () => settingsOf({}, 250),
  });
  ctrl.playArrived();
  assert.equal(clips.arrived.volume, 1);
  const quiet = createOrderSoundController(clips, {
    settings: () => settingsOf({}, -5),
  });
  quiet.playArrived();
  assert.equal(clips.arrived.volume, 0);
});

test("without Web Audio a synth choice falls back to the original clip", () => {
  const clips = {
    newOrder: fakeClip(),
    arrived: fakeClip(),
    amended: fakeClip(),
  };
  const ctrl = createOrderSoundController(clips, {
    synth: fakeSynth(false).synth,
    settings: () => settingsOf({ amended: "bell" }, 60),
  });
  ctrl.playAmended();
  assert.equal(clips.amended.plays(), 1);
  assert.equal(clips.amended.volume, 0.6);
});

test("preview plays once, stops whatever was playing, and never starts the new-order replays", () => {
  const clips = {
    newOrder: fakeClip(),
    arrived: fakeClip(),
    amended: fakeClip(),
  };
  const synth = fakeSynth();
  let current = settingsOf({});
  const ctrl = createOrderSoundController(clips, {
    synth: synth.synth,
    settings: () => current,
  });
  ctrl.playNewOrder();
  ctrl.preview("newOrder");
  assert.equal(clips.newOrder.plays(), 2);
  clips.newOrder.finish();
  assert.equal(clips.newOrder.plays(), 2, "a preview is a single play");
  ctrl.preview("arrived");
  assert.ok(clips.newOrder.pauses() > 0);
  assert.ok(synth.stops() >= 2);
  current = settingsOf({ amended: "ping" }, 30);
  ctrl.preview("amended");
  assert.deepEqual(synth.calls.at(-1), {
    sound: "ping",
    volume: 0.3,
    repeats: 1,
  });
});

function fakeContext(state: "running" | "suspended" = "running") {
  const gains: { value: number; peaks: number[] }[] = [];
  const oscillators: {
    type: string;
    freq: number;
    starts: number[];
    stops: (number | undefined)[];
  }[] = [];
  let resumes = 0;
  let closed = false;
  let release: () => void = () => {};
  const ctx: AudioContextLike & { state: string } = {
    state,
    currentTime: 10,
    destination: {},
    resume() {
      resumes += 1;
      return new Promise<void>((resolve) => {
        release = () => {
          ctx.state = "running";
          resolve();
        };
      });
    },
    async close() {
      closed = true;
    },
    createGain() {
      const record = { value: 1, peaks: [] as number[] };
      gains.push(record);
      return {
        gain: {
          get value() {
            return record.value;
          },
          set value(v: number) {
            record.value = v;
          },
          setValueAtTime: () => undefined,
          linearRampToValueAtTime: (v: number) => {
            record.peaks.push(v);
          },
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        disconnect: () => undefined,
      };
    },
    createOscillator() {
      const record = {
        type: "",
        freq: 0,
        starts: [] as number[],
        stops: [] as (number | undefined)[],
      };
      oscillators.push(record);
      return {
        get type() {
          return record.type as OscillatorType;
        },
        set type(v: OscillatorType) {
          record.type = v;
        },
        frequency: {
          get value() {
            return record.freq;
          },
          set value(v: number) {
            record.freq = v;
          },
        },
        connect: () => undefined,
        start: (t: number) => {
          record.starts.push(t);
        },
        stop: (t?: number) => {
          record.stops.push(t);
        },
      };
    },
  };
  return {
    ctx,
    gains,
    oscillators,
    resumes: () => resumes,
    closed: () => closed,
    release: () => release(),
  };
}

test("the synth sets the master gain to the volume and schedules every tone of every repeat", () => {
  const fake = fakeContext();
  const synth = createSynthPlayer(() => fake.ctx);
  assert.equal(synth.play("bell", 0.4, 3), true);
  assert.equal(fake.gains[0].value, 0.4);
  assert.equal(fake.oscillators.length, SYNTH_SOUNDS.bell.tones.length * 3);
  assert.ok(fake.oscillators.every((o) => o.starts[0] > fake.ctx.currentTime));
  synth.play("beeps", 7, 1);
  assert.equal(
    fake.gains.at(-SYNTH_SOUNDS.beeps.tones.length - 1)!.value,
    1,
    "gain is clamped to 0..1",
  );
  assert.ok(
    fake.oscillators
      .slice(0, SYNTH_SOUNDS.bell.tones.length * 3)
      .every((o) => o.stops.length === 2),
    "a new alert stops the last",
  );
  synth.dispose();
  assert.equal(fake.closed(), true);
});

test("a suspended context resumes before playing, and a late resume plays nothing", async () => {
  const fake = fakeContext("suspended");
  let clock = 0;
  const synth = createSynthPlayer(
    () => fake.ctx,
    () => clock,
  );
  synth.play("ping", 1, 1);
  assert.equal(fake.resumes(), 1);
  assert.equal(fake.oscillators.length, 0);
  fake.release();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fake.oscillators.length, SYNTH_SOUNDS.ping.tones.length);

  const late = fakeContext("suspended");
  const slow = createSynthPlayer(
    () => late.ctx,
    () => clock,
  );
  slow.play("ping", 1, 1);
  clock += 60_000; // the tablet stayed locked; the next tap resumes audio much later
  late.release();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(late.oscillators.length, 0);
});

test("no Web Audio support reports false so the caller falls back", () => {
  assert.equal(createSynthPlayer(() => null).play("bell", 1, 1), false);
});

test("synth alerts never clip: overlapping tone envelopes stay under full scale", () => {
  for (const [name, { tones, length }] of Object.entries(SYNTH_SOUNDS)) {
    let loudest = 0;
    for (let t = 0; t <= length; t += 0.001) {
      let sum = 0;
      for (const tone of tones) {
        const since = t - tone.at;
        if (since < 0 || since > tone.dur) continue;
        sum +=
          since < 0.005
            ? tone.peak * (since / 0.005)
            : tone.peak *
              Math.pow(
                0.0001 / tone.peak,
                (since - 0.005) / (tone.dur - 0.005),
              );
      }
      loudest = Math.max(loudest, sum);
    }
    assert.ok(loudest <= 0.9, `${name} peaks at ${loudest.toFixed(2)}`);
    assert.ok(loudest >= 0.2, `${name} is too quiet at ${loudest.toFixed(2)}`);
    assert.ok(
      tones.every((tone) => tone.at + tone.dur <= length + 0.05),
      `${name} tones end inside its length`,
    );
  }
});

test("the sound choices are genuinely distinct", () => {
  const signature = (sound: SynthSound) =>
    JSON.stringify(
      SYNTH_SOUNDS[sound].tones.map((t) => [t.freq, t.wave, t.at]),
    );
  const all = (Object.keys(SYNTH_SOUNDS) as SynthSound[]).map(signature);
  assert.equal(new Set(all).size, all.length);
});

function fakeTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;
  return {
    timers: {
      set(run: () => void, ms: number) {
        next += 1;
        pending.set(next, { run, ms });
        return next;
      },
      clear(id: unknown) {
        pending.delete(id as number);
      },
    },
    pending: () => [...pending.values()],
    flush() {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, item] of due) item.run();
    },
  };
}

function voiceSet() {
  return { newOrder: fakeClip(), arrived: fakeClip(), amended: fakeClip() };
}

test("voice is the default: each event plays its own MP3 at the chosen volume", () => {
  const clips = voiceSet();
  const voice = voiceSet();
  let volume = 100;
  const ctrl = createOrderSoundController(clips, {
    voice,
    settings: () => ({ ...DEFAULT_ORDER_SOUND_SETTINGS, volume }),
  });
  ctrl.playArrived();
  assert.equal(voice.arrived.plays(), 1);
  assert.equal(voice.arrived.volume, 1);
  volume = 35;
  ctrl.playAmended();
  assert.equal(voice.amended.plays(), 1);
  assert.equal(voice.amended.volume, 0.35);
  assert.deepEqual(
    [clips.newOrder.plays(), clips.arrived.plays(), clips.amended.plays()],
    [0, 0, 0],
  );
});

test("a repeating voice clip waits for its end plus a gap, so it never overlaps itself", () => {
  const clips = voiceSet();
  const voice = voiceSet();
  const clock = fakeTimers();
  const ctrl = createOrderSoundController(clips, {
    voice,
    timers: clock.timers,
  });
  ctrl.playNewOrder();
  assert.equal(voice.newOrder.plays(), 1);
  assert.equal(
    clock.pending().length,
    0,
    "nothing is scheduled while the clip is still speaking",
  );
  for (let round = 2; round <= NEW_ORDER_CHIME_PLAYS; round += 1) {
    voice.newOrder.finish();
    assert.equal(voice.newOrder.plays(), round - 1, "no replay before the gap");
    assert.deepEqual(
      clock.pending().map((p) => p.ms),
      [REPEAT_GAP_MS],
    );
    clock.flush();
    assert.equal(voice.newOrder.plays(), round);
    assert.equal(voice.newOrder.currentTime, 0);
  }
  voice.newOrder.finish();
  assert.equal(clock.pending().length, 0);
  assert.equal(voice.newOrder.plays(), NEW_ORDER_CHIME_PLAYS);
});

test("switching, previewing, stopping or disposing clears the pending repeat and the ended listener", () => {
  const clips = voiceSet();
  const voice = voiceSet();
  const clock = fakeTimers();
  let sounds = { ...DEFAULT_ORDER_SOUND_SETTINGS.sounds };
  const ctrl = createOrderSoundController(clips, {
    voice,
    timers: clock.timers,
    settings: () => ({ volume: 100, sounds }),
  });

  ctrl.playNewOrder();
  voice.newOrder.finish();
  assert.equal(clock.pending().length, 1);
  ctrl.playArrived(); // a new alert replaces the repeating one
  assert.equal(clock.pending().length, 0);
  assert.ok(voice.newOrder.paused);
  assert.equal(voice.newOrder.currentTime, 0);
  voice.newOrder.finish();
  assert.equal(voice.newOrder.plays(), 1, "the stopped clip never replays");
  assert.equal(voice.arrived.plays(), 1);

  sounds = { ...sounds, amended: "original" };
  ctrl.preview("amended");
  assert.ok(voice.arrived.paused);
  assert.equal(clips.amended.plays(), 1);
  assert.equal(voice.amended.plays(), 0);

  ctrl.playNewOrder();
  ctrl.stop();
  assert.ok(voice.newOrder.paused);
  voice.newOrder.finish();
  assert.equal(clock.pending().length, 0);

  ctrl.playNewOrder();
  ctrl.dispose();
  voice.newOrder.finish();
  assert.equal(clock.pending().length, 0);
  assert.equal(voice.newOrder.plays(), 3);
});

test("preview plays the voice clip once at the chosen volume", () => {
  const clips = voiceSet();
  const voice = voiceSet();
  const clock = fakeTimers();
  const ctrl = createOrderSoundController(clips, {
    voice,
    timers: clock.timers,
    settings: () => ({ ...DEFAULT_ORDER_SOUND_SETTINGS, volume: 60 }),
  });
  ctrl.preview("newOrder");
  assert.equal(voice.newOrder.plays(), 1);
  assert.equal(voice.newOrder.volume, 0.6);
  voice.newOrder.finish();
  assert.equal(clock.pending().length, 0);
});

test("a voice clip that fails to play falls back to the classic clip once, with no unhandled rejection", async () => {
  const clips = voiceSet();
  const voice = voiceSet();
  voice.arrived.play = async () => {
    throw new Error("NotSupportedError");
  };
  const ctrl = createOrderSoundController(clips, {
    voice,
    settings: () => ({ ...DEFAULT_ORDER_SOUND_SETTINGS, volume: 50 }),
  });
  ctrl.playArrived();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clips.arrived.plays(), 1);
  assert.equal(clips.arrived.volume, 0.5);

  // A failure after the alert was replaced does nothing.
  voice.amended.play = () =>
    new Promise((_, reject) =>
      setImmediate(() => reject(new Error("AbortError"))),
    );
  ctrl.playAmended();
  ctrl.playNewOrder();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clips.amended.plays(), 0);
});

test("saved classic and synth choices still play their own sound alongside voice", () => {
  const clips = voiceSet();
  const voice = voiceSet();
  const synth = fakeSynth();
  const ctrl = createOrderSoundController(clips, {
    voice,
    synth: synth.synth,
    settings: () => settingsOf({ newOrder: "original", arrived: "ping" }),
  });
  ctrl.playNewOrder();
  assert.equal(clips.newOrder.plays(), 1);
  ctrl.playArrived();
  assert.deepEqual(synth.calls.at(-1), {
    sound: "ping",
    volume: 1,
    repeats: 1,
  });
  ctrl.playAmended();
  assert.equal(voice.amended.plays(), 1);
  assert.equal(voice.newOrder.plays() + voice.arrived.plays(), 0);
});

test("the three voice MP3s ship in public/ and the classic WAVs stay", () => {
  for (const file of [
    "voice-new-order.mp3",
    "voice-customer-arrived.mp3",
    "voice-order-amended.mp3",
  ]) {
    const buf = readFileSync(`public/${file}`);
    assert.ok(buf.length > 10_000, file);
    const id3 = buf.subarray(0, 3).toString("ascii") === "ID3";
    const frame = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
    assert.ok(id3 || frame, `${file} is not an MP3`);
  }
  for (const file of [
    "order-chime.wav",
    "arrived-chime.wav",
    "order-amended-ringtone.wav",
  ]) {
    assert.equal(
      readFileSync(`public/${file}`).subarray(0, 4).toString("ascii"),
      "RIFF",
    );
  }
});
