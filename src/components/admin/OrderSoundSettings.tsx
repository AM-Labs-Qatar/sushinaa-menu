"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "@/i18n/locale";
import { OpsIcon } from "./OperationsUI";
import {
  ORDER_SOUND_CHOICES,
  ORDER_SOUND_EVENTS,
  type OrderSoundChoice,
  type OrderSoundEvent,
  type OrderSoundSettings as Settings,
} from "./order-sound-settings";

const EVENTS: Record<OrderSoundEvent, { en: string; ar: string }> = {
  newOrder: { en: "New order", ar: "طلب جديد" },
  arrived: { en: "Customer arrived", ar: "وصل العميل" },
  amended: { en: "Order amended", ar: "طلب معدّل" },
};
const CHOICES: Record<OrderSoundChoice, { en: string; ar: string }> = {
  voice: { en: "Voice alerts", ar: "تنبيهات صوتية" },
  original: { en: "Classic chime", ar: "النغمة الكلاسيكية" },
  bell: { en: "Double bell", ar: "جرس مزدوج" },
  ping: { en: "Kitchen ping", ar: "رنين المطبخ" },
  beeps: { en: "Urgent beeps", ar: "تنبيه عاجل" },
};
const PANEL = "order-sound-settings";
const EDGE = 8;

type Props = {
  settings: Settings;
  muted: boolean;
  onChange: (next: Settings) => void;
  onPreview: (event: OrderSoundEvent) => void;
};

/** Live orders header popover: this tablet's sound per event, a preview for each, and the volume. */
export function OrderSoundSettings({
  settings,
  muted,
  onChange,
  onPreview,
}: Props) {
  const { lang } = useLocale();
  const ar = lang === "ar";
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Fixed beside the button and clamped inside the viewport, so it never clips on a phone or tablet.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = buttonRef.current;
      const panel = panelRef.current;
      if (!button || !panel) return;
      const anchor = button.getBoundingClientRect();
      const viewport = document.documentElement.clientWidth;
      const height = window.innerHeight;
      panel.style.maxHeight = `${height - EDGE * 2}px`;
      const { offsetWidth: width, offsetHeight: tall } = panel;
      const start = ar ? anchor.left : anchor.right - width;
      // Below the button when it fits; on a short screen, slide up so the whole panel stays visible.
      const top = Math.min(anchor.bottom + EDGE, height - tall - EDGE);
      panel.style.left = `${Math.max(EDGE, Math.min(start, viewport - width - EDGE))}px`;
      panel.style.top = `${Math.max(EDGE, top)}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, ar]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        panelRef.current?.contains(target) ||
        buttonRef.current?.contains(target)
      )
        return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const percent = new Intl.NumberFormat(lang, { style: "percent" }).format(
    settings.volume / 100,
  );
  return (
    <span className="ops-sound-settings">
      <button
        ref={buttonRef}
        type="button"
        className="ops-quiet-button ops-icon-btn"
        aria-expanded={open}
        aria-controls={PANEL}
        aria-label={text("Sound settings", "إعدادات الصوت")}
        title={text("Sound settings", "إعدادات الصوت")}
        onClick={() => setOpen((v) => !v)}
      >
        <OpsIcon name="settings" size={16} />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={PANEL}
          className="ops-sound-panel"
          role="dialog"
          aria-labelledby={`${PANEL}-title`}
        >
          <h2 id={`${PANEL}-title`}>
            {text("Sounds on this tablet", "أصوات هذا الجهاز")}
          </h2>
          {muted && (
            <p className="ops-sound-note is-muted">
              {text(
                "Alerts are muted. Preview still plays.",
                "التنبيهات مكتومة. المعاينة تعمل مع ذلك.",
              )}
            </p>
          )}
          {ORDER_SOUND_EVENTS.map((event) => {
            const label = EVENTS[event];
            return (
              <div key={event} className="ops-sound-row">
                <label htmlFor={`${PANEL}-${event}`}>
                  {text(label.en, label.ar)}
                </label>
                <select
                  id={`${PANEL}-${event}`}
                  value={settings.sounds[event]}
                  onChange={(e) =>
                    onChange({
                      ...settings,
                      sounds: {
                        ...settings.sounds,
                        [event]: e.target.value as OrderSoundChoice,
                      },
                    })
                  }
                >
                  {ORDER_SOUND_CHOICES.map((choice) => (
                    <option key={choice} value={choice}>
                      {text(CHOICES[choice].en, CHOICES[choice].ar)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ops-quiet-button"
                  onClick={() => onPreview(event)}
                  aria-label={text(
                    `Preview ${label.en.toLowerCase()} sound`,
                    `معاينة صوت ${label.ar}`,
                  )}
                >
                  <OpsIcon name="sound" size={15} />
                  {text("Preview", "معاينة")}
                </button>
              </div>
            );
          })}
          <div className="ops-sound-volume">
            <label htmlFor={`${PANEL}-volume`}>
              {text("Volume", "مستوى الصوت")}
            </label>
            <output htmlFor={`${PANEL}-volume`}>{percent}</output>
            <input
              id={`${PANEL}-volume`}
              type="range"
              min={0}
              max={100}
              step={5}
              value={settings.volume}
              aria-valuetext={percent}
              onChange={(e) =>
                onChange({ ...settings, volume: Number(e.target.value) })
              }
            />
          </div>
          <p className="ops-sound-note">
            {text(
              "This volume works within the tablet's media volume. Turn the tablet up if alerts are still quiet.",
              "يعمل هذا المستوى ضمن صوت الوسائط في الجهاز. ارفع صوت الجهاز إذا بقيت التنبيهات منخفضة.",
            )}
          </p>
        </div>
      )}
    </span>
  );
}
