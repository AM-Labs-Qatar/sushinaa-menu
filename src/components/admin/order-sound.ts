export type AudioClip = {
  paused: boolean;
  muted: boolean;
  currentTime: number;
  play(): Promise<void>;
  pause(): void;
  addEventListener?(type: 'ended', listener: () => void): void;
  removeEventListener?(type: 'ended', listener: () => void): void;
};

export type OrderSoundClips = {
  newOrder: AudioClip;
  arrived: AudioClip;
  amended: AudioClip;
};

/** New-order chime plays 3 times (~2.2s × 3 ≈ 6.6s) so kitchen hears it clearly. */
export const NEW_ORDER_CHIME_PLAYS = 3;

export type OrderSoundController = {
  unlock(): void;
  playNewOrder(): void;
  playArrived(): void;
  playAmended(): void;
  dispose(): void;
};

/**
 * One owner for kitchen alert playback:
 * - New order: longer chime (replays twice, 3 plays total ≈ 6.6s).
 * - Amended order: distinct loud ringtone (~4.6s), plays once per edit.
 * - Customer arrived: arrival chime, plays once.
 */
export function createOrderSoundController(clips: OrderSoundClips): OrderSoundController {
  let remainingNewOrderPlays = 0;

  const onNewOrderEnded = () => {
    if (remainingNewOrderPlays <= 0) return;
    remainingNewOrderPlays -= 1;
    clips.newOrder.currentTime = 0;
    void clips.newOrder.play().catch(() => {
      remainingNewOrderPlays = 0;
    });
  };

  clips.newOrder.addEventListener?.('ended', onNewOrderEnded);

  const playOnce = (clip: AudioClip) => {
    clip.currentTime = 0;
    void clip.play().catch(() => {});
  };

  return {
    unlock() {
      for (const clip of [clips.newOrder, clips.arrived, clips.amended]) {
        if (!clip.paused) continue;
        clip.muted = true;
        void clip.play()
          .then(() => {
            clip.pause();
            clip.currentTime = 0;
            clip.muted = false;
          })
          .catch(() => {
            clip.muted = false;
          });
      }
    },
    playNewOrder() {
      remainingNewOrderPlays = NEW_ORDER_CHIME_PLAYS - 1;
      clips.newOrder.currentTime = 0;
      void clips.newOrder.play().catch(() => {
        remainingNewOrderPlays = 0;
      });
    },
    playArrived() {
      playOnce(clips.arrived);
    },
    playAmended() {
      playOnce(clips.amended);
    },
    dispose() {
      remainingNewOrderPlays = 0;
      clips.newOrder.removeEventListener?.('ended', onNewOrderEnded);
      clips.newOrder.pause();
      clips.arrived.pause();
      clips.amended.pause();
    },
  };
}
