"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/i18n/locale";
import { configuredBranches } from "@/branches/branches";
import { nationalPhone } from "@/ordering/checkout/validation";
import { staffLabels, staffStatus, type StaffStatus } from "@/ordering/status";
import type { OrderSummary } from "@/ordering/contracts";
import { OrderDetail } from "./OrderDetail";
import { StatusBadge } from "./StatusBadge";
import type { Role } from "@/cms/permissions";
import type { MenuData } from "@/cms/schema";
import { createOrderPoller, POLL_FULL_MS } from "./order-poller";
import { connectOrderEvents } from "./order-events";
import {
  createOrderSoundController,
  createSynthPlayer,
  type OrderSoundController,
} from "./order-sound";
import {
  DEFAULT_ORDER_SOUND_SETTINGS,
  readOrderSoundSettings,
  writeOrderSoundSettings,
  type OrderSoundEvent,
  type OrderSoundSettings as SoundSettings,
} from "./order-sound-settings";
import { OrderSoundSettings } from "./OrderSoundSettings";
import {
  AUTO_PRINT_EVENT,
  AUTO_PRINT_STORAGE_KEY,
  autoPrintEnabled,
} from "@/ordering/live-auto-print";
import { formatOrderNumber } from "@/ordering/order-number";
import { formatOrderArrival, formatQatarDateTime } from "@/lib/datetime";
import { OpsIcon, useAdminClock, useOperations } from "./OperationsUI";
import { qatarDate } from "@/ordering/operations-calendar";
import type { OrderIntent } from "./Dashboard";
import {
  HISTORY_DISPLAY_DAYS,
  historyEarliestDate,
  historyLatestDate,
  historyRangeAllowed,
} from "@/ordering/history-window";
import { createLiveRefetchGate } from "./live-refetch";

type List = {
  rows: OrderSummary[];
  more: boolean;
  newCount: number;
  arrivedCount?: number;
  amendedCount?: number;
  unprintedCount?: number;
  autoPrint?: OrderSummary[];
  amendedAutoPrint?: OrderSummary[];
  amendedPendingCount?: number;
  version?: string;
};
const AUTO_PRINT = AUTO_PRINT_STORAGE_KEY;
type Props = {
  active: boolean;
  onUnread: (n: number) => void;
  onPoll?: (body: List) => void;
  role: Role;
  menu: MenuData;
  branch?: string;
  view?: "active" | "history" | "voided";
  intent?: OrderIntent & { key?: number };
  approvalToken?: string;
};
export function Orders({
  active,
  onUnread,
  onPoll,
  role,
  menu,
  branch = "",
  view = "active",
  intent = {},
  approvalToken,
}: Props) {
  const router = useRouter();
  const { lang } = useLocale();
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const [sound, setSound] = useState(true),
    [autoPrint, setAutoPrint] = useState(false),
    [revision, setRevision] = useState(0),
    [paused, setPaused] = useState(false),
    [lastOk, setLastOk] = useState<string | null>(null),
    [amendedPending, setAmendedPending] = useState(0),
    [soundSettings, setSoundSettings] = useState<SoundSettings>(
      DEFAULT_ORDER_SOUND_SETTINGS,
    );
  const latest = useRef<string | null>(null),
    arrivedCursor = useRef<string | null>(null),
    amendedCursor = useRef<string | null>(null),
    unread = useRef(0),
    soundCtrl = useRef<OrderSoundController | null>(null),
    activeRef = useRef(active),
    soundRef = useRef(sound),
    soundSettingsRef = useRef(soundSettings),
    viewRef = useRef(view),
    onPollRef = useRef(onPoll);
  const [gate] = useState(createLiveRefetchGate);
  const wakeFull = useRef<() => void>(() => {});
  useEffect(() => {
    activeRef.current = active;
    if (active) {
      unread.current = 0;
      onUnread(0);
    }
  }, [active, onUnread]);
  useEffect(() => {
    soundRef.current = sound;
  }, [sound]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);
  useEffect(() => {
    const chime = new Audio("/order-chime.wav");
    chime.preload = "auto";
    const arrived = new Audio("/arrived-chime.wav");
    arrived.preload = "auto";
    const amended = new Audio("/order-amended-ringtone.wav");
    amended.preload = "auto";
    const voice = {
      newOrder: new Audio("/voice-new-order.mp3"),
      arrived: new Audio("/voice-customer-arrived.mp3"),
      amended: new Audio("/voice-order-amended.mp3"),
    };
    for (const clip of Object.values(voice)) clip.preload = "auto";
    const controller = createOrderSoundController(
      { newOrder: chime, arrived, amended },
      {
        synth: createSynthPlayer(),
        voice,
        settings: () => soundSettingsRef.current,
      },
    );
    soundCtrl.current = controller;
    const timer = setTimeout(() => {
      try {
        setSound(localStorage.getItem("sushinaa-order-sound") !== "false");
        setAutoPrint(autoPrintEnabled(localStorage.getItem(AUTO_PRINT)));
      } catch {
        /* Optional preference. */
      }
      const saved = readOrderSoundSettings();
      soundSettingsRef.current = saved;
      setSoundSettings(saved);
    }, 0);
    const unlock = () => {
      if (!soundRef.current) return;
      controller.unlock();
      document.removeEventListener("pointerdown", unlock, true);
      document.removeEventListener("keydown", unlock, true);
    };
    document.addEventListener("pointerdown", unlock, true);
    document.addEventListener("keydown", unlock, true);
    return () => {
      clearTimeout(timer);
      controller.dispose();
      soundCtrl.current = null;
      document.removeEventListener("pointerdown", unlock, true);
      document.removeEventListener("keydown", unlock, true);
    };
  }, []);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    let live = true,
      initial = true;
    const controller = new AbortController();
    // Keep polling while this tab is open but unfocused so arrival/new-order/edit alerts still fire.
    // A hidden tab polls slower; the SSE wake below still polls at once.
    // timed: the last full poll had unprinted or amended tickets, whose auto-print claims and window change with time.
    let version: string | null = null,
      fullAt = 0,
      timed = true,
      full = false;
    const poller = createOrderPoller({
      hidden: () => false,
      background: () => document.hidden,
      onUnauthorized: () => router.push("/admin/login"),
      poll: async () => {
        try {
          const since = latest.current;
          const params = new URLSearchParams(
            since ? { since } : { limit: "1" },
          );
          if (arrivedCursor.current)
            params.set("arrivedSince", arrivedCursor.current);
          if (amendedCursor.current)
            params.set("amendedSince", amendedCursor.current);
          if (
            version &&
            !full &&
            (!timed || Date.now() - fullAt < POLL_FULL_MS)
          )
            params.set("version", version);
          full = false;
          const r = await fetch(`/api/admin/orders?${params}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (r.status === 401) return "unauthorized";
          const body: List | { unchanged: true } = await r.json();
          if (!r.ok) throw Error("Unavailable");
          if (!live) return "ok";
          setPaused(false);
          setLastOk(new Date().toISOString());
          // No orders write since the last poll: keep the cursors so nothing written after the server's read is skipped.
          if ("unchanged" in body) return "unchanged";
          const changed = body.version !== version;
          version = body.version ?? null;
          fullAt = Date.now();
          timed =
            (body.unprintedCount ?? 0) > 0 ||
            (body.amendedPendingCount ?? 0) > 0;
          // Any orders write marks the live list stale, even when the SSE event was missed.
          if (changed && !initial) gate.markKitchenEvent();
          setAmendedPending(body.amendedPendingCount ?? 0);
          onPollRef.current?.(body);
          const arrived = initial ? 0 : (body.arrivedCount ?? 0);
          const amended = initial ? 0 : (body.amendedCount ?? 0);
          let newOrders = 0;
          if (body.rows.length) {
            newOrders = initial
              ? 0
              : latest.current
                ? body.newCount
                : body.rows.length;
            latest.current = body.rows[0].id;
            if (newOrders && !activeRef.current) {
              unread.current += newOrders;
              onUnread(unread.current);
            }
          }
          if (soundRef.current) {
            if (amended) soundCtrl.current?.playAmended();
            else if (arrived) soundCtrl.current?.playArrived();
            else if (newOrders) soundCtrl.current?.playNewOrder();
          }
          if (
            !initial &&
            activeRef.current &&
            viewRef.current === "active" &&
            gate.shouldRefetch({
              newOrders,
              arrived,
              amended,
              cursorMoved: latest.current !== since,
            })
          )
            setRevision((v) => v + 1);
          const nowIso = new Date().toISOString();
          arrivedCursor.current = nowIso;
          amendedCursor.current = nowIso;
          initial = false;
          return changed ? "ok" : "unchanged";
        } catch {
          if (live) setPaused(true);
          return "fail";
        }
      },
    });
    // SSE wakes the poller as soon as kitchen activity changes; the timed poll stays as fallback.
    // A kitchen event also covers status changes and voids from other devices, which the poll counts miss.
    const events = connectOrderEvents({
      onEvent: () => {
        if (live) {
          gate.markKitchenEvent();
          poller.wake();
        }
      },
    });
    wakeFull.current = () => {
      full = true;
      void poller.wake();
    };
    const onVisible = () => {
      if (!document.hidden) poller.wake();
    };
    const onAutoPrint = () => {
      let on = false;
      try {
        on = autoPrintEnabled(localStorage.getItem(AUTO_PRINT));
      } catch {
        /* Optional preference. */
      }
      setAutoPrint(on);
      if (on) wakeFull.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("storage", onAutoPrint);
    window.addEventListener(AUTO_PRINT_EVENT, onAutoPrint);
    void poller.start();
    return () => {
      live = false;
      controller.abort();
      events.stop();
      poller.stop();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", onAutoPrint);
      window.removeEventListener(AUTO_PRINT_EVENT, onAutoPrint);
    };
  }, [gate, onUnread, router]);
  useEffect(() => {
    if (active && view === "active") wakeFull.current();
  }, [active, view]);
  const changeSoundSettings = (next: SoundSettings) => {
    soundSettingsRef.current = next;
    setSoundSettings(next);
    writeOrderSoundSettings(next);
    soundCtrl.current?.unlock();
  };
  const previewSound = (event: OrderSoundEvent) =>
    soundCtrl.current?.preview(event);
  if (!active) return null;
  return (
    <section
      className="staff-orders ops-orders"
      dir={lang === "ar" ? "rtl" : "ltr"}
    >
      {paused && (
        <div className="ops-order-tools">
          <div className="ops-connection is-paused" role="status">
            <span className="ops-live-dot" />
            {text(
              "Updates paused, retrying",
              "التحديثات متوقفة، جارٍ إعادة المحاولة",
            )}
            {lastOk && (
              <small>
                {new Date(lastOk).toLocaleTimeString(lang, {
                  timeZone: "Asia/Qatar",
                  hour: "numeric",
                  minute: "2-digit",
                  hour12: true,
                })}
              </small>
            )}
          </div>
        </div>
      )}
      {view === "active" && amendedPending > 0 && (
        <div className="ops-order-tools">
          <div
            className="ops-connection is-paused ops-amended-alert"
            role="alert"
          >
            <span className="ops-live-dot" />
            {amendedPending === 1
              ? text(
                  "1 amended order waiting to print",
                  "طلب معدّل واحد بانتظار الطباعة",
                )
              : text(
                  `${amendedPending} amended orders waiting to print`,
                  `${amendedPending} طلبات معدّلة بانتظار الطباعة`,
                )}
          </div>
        </div>
      )}
      <OrderWorkspace
        key={`${view}:${branch}:${intent.key ?? 0}`}
        view={view}
        branch={branch}
        role={role}
        menu={menu}
        revision={revision}
        refresh={refresh}
        intent={intent}
        approvalToken={approvalToken}
        sound={sound}
        soundSettings={soundSettings}
        onSoundSettings={changeSoundSettings}
        onPreviewSound={previewSound}
        autoPrint={autoPrint}
        onAutoPrint={() => {
          try {
            localStorage.setItem(AUTO_PRINT, String(!autoPrint));
            window.dispatchEvent(new Event(AUTO_PRINT_EVENT));
          } catch {
            /* Optional. */
          }
        }}
        onSound={() => {
          const next = !sound;
          soundRef.current = next;
          setSound(next);
          try {
            localStorage.setItem("sushinaa-order-sound", String(next));
          } catch {
            /* Optional. */
          }
          if (next) soundCtrl.current?.playNewOrder();
          else soundCtrl.current?.stop();
        }}
      />
    </section>
  );
}
function historyDate(offset = 0) {
  return qatarDate(new Date(Date.now() + offset * 86400000));
}
function applyPeriod(
  value: string,
  setFrom: (v: string) => void,
  setTo: (v: string) => void,
  history: boolean,
) {
  if (value === "all") {
    setFrom("");
    setTo("");
    return;
  }
  if (value === "custom") return;
  const offset =
    value === "today"
      ? 0
      : value === "yesterday"
        ? -1
        : value === "30d"
          ? -(HISTORY_DISPLAY_DAYS - 1)
          : value === "7d"
            ? -6
            : -6;
  let from = historyDate(offset);
  if (history) {
    const earliest = historyEarliestDate();
    if (from < earliest) from = earliest;
  }
  setFrom(from);
  setTo(historyDate(value === "yesterday" ? -1 : 0));
}
function OrderWorkspace({
  view,
  branch,
  role,
  menu,
  revision,
  refresh,
  intent,
  approvalToken,
  sound,
  onSound,
  soundSettings,
  onSoundSettings,
  onPreviewSound,
  autoPrint,
  onAutoPrint,
}: {
  view: "active" | "history" | "voided";
  branch: string;
  role: Role;
  menu: MenuData;
  revision: number;
  refresh: () => void;
  intent: OrderIntent;
  approvalToken?: string;
  sound: boolean;
  onSound: () => void;
  soundSettings: SoundSettings;
  onSoundSettings: (next: SoundSettings) => void;
  onPreviewSound: (event: OrderSoundEvent) => void;
  autoPrint: boolean;
  onAutoPrint: () => void;
}) {
  const { lang } = useLocale();
  const ar = lang === "ar";
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const branches = configuredBranches(menu.branches);
  const history = view === "history";
  const voided = view === "voided";
  const [status, setStatus] = useState(intent.status ?? ""),
    [unprinted, setUnprinted] = useState(Boolean(intent.unprinted));
  const [surface, setSurface] = useState<"" | "pickup" | "staff">("");
  const [mine, setMine] = useState(false);
  // Deep-link from Coupons: open detail, search that id, and drop the default 30d history window.
  const deepLink = Boolean(intent.orderId);
  const [from, setFrom] = useState(
      (history || voided) && !deepLink ? historyEarliestDate() : "",
    ),
    [to, setTo] = useState(
      (history || voided) && !deepLink ? historyLatestDate() : "",
    ),
    [period, setPeriod] = useState(
      (history || voided) && !deepLink ? "30d" : "all",
    );
  const [q, setQ] = useState(intent.orderId ?? ""),
    [search, setSearch] = useState(intent.orderId ?? ""),
    [page, setPage] = useState(1),
    [result, setResult] = useState<{ key: string; data: List } | null>(null),
    [detail, setDetail] = useState<string | null>(intent.orderId ?? null),
    [error, setError] = useState("");
  const { data: operations, refresh: refreshCounts } = useOperations(
    branch,
    "today",
    "",
    "",
    view === "active",
    approvalToken,
  );
  const now = useAdminClock();
  const refreshAll = useCallback(() => {
    refresh();
    refreshCounts();
  }, [refresh, refreshCounts]);
  const query = new URLSearchParams({
    page: String(page),
    limit: history || voided ? "25" : "50",
    view,
  });
  for (const [key, value] of Object.entries({
    branch,
    status,
    from,
    to,
    q: search,
    unprinted: unprinted && !history && !voided ? "1" : "",
    surface,
    mine: mine ? "1" : "",
  }))
    if (value) query.set(key, value);
  const queryKey = query.toString();
  const hasDates = Boolean(from || to);
  // Deep-link opens detail by id; list may omit dates. Browse history always needs a window ≤ 31 days; the voided view is an audit view with the same window.
  const valid =
    history || voided
      ? (!hasDates && deepLink) ||
        Boolean(from && to && historyRangeAllowed(from, to))
      : !hasDates ||
        Boolean(
          from &&
          to &&
          from <= to &&
          (Date.parse(to) - Date.parse(from)) / 86400000 < 92,
        );
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    fetch(`/api/admin/orders?${queryKey}`, {
      cache: "no-store",
      signal: controller.signal,
      ...(approvalToken
        ? { headers: { "x-supervisor-approval": approvalToken } }
        : {}),
    })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw Error(body.code);
        setResult({ key: queryKey, data: body });
        setError("");
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          setError(e.message === "INVALID" ? "INVALID" : "LOAD_FAILED");
      });
    return () => controller.abort();
  }, [queryKey, revision, valid, approvalToken]);
  const num = (value: number) => new Intl.NumberFormat(lang).format(value);
  const counts = operations?.counts;
  const selectStatus = (value: string) => {
    setStatus(value);
    setPage(1);
  };
  const openOrder = (id: string) =>
    setDetail((cur) => (cur === id ? null : id));
  const filters =
    history || voided
      ? ["", "collected", "cancelled"]
      : ["", "received", "preparing", "ready"];
  const filteredData = valid && result?.key === queryKey ? result.data : null;
  return (
    <>
      <div className="ops-order-filterbar">
        <div
          className="ops-status-tabs ops-source-tabs"
          role="radiogroup"
          aria-label={text("Order source", "مصدر الطلب")}
        >
          {(
            [
              ["", "All", "الكل"],
              ["staff", "Staff POS", "نقطة بيع الموظفين"],
              ["pickup", "Car collection", "استلام بالسيارة"],
            ] as const
          ).map(([value, en, arabic]) => (
            <button
              key={value || "all-surfaces"}
              type="button"
              role="radio"
              aria-checked={surface === value}
              onClick={() => {
                setSurface(value);
                setPage(1);
              }}
              className="ops-status-tab"
            >
              {text(en, arabic)}
            </button>
          ))}
        </div>
        <span className="ops-filter-sep" aria-hidden="true" />
        <div
          className="ops-status-tabs"
          role="group"
          aria-label={text("My orders filter", "تصفية طلباتي")}
        >
          <button
            type="button"
            aria-pressed={mine}
            onClick={() => {
              setMine((v) => !v);
              setPage(1);
            }}
            className="ops-status-tab ops-mine-tab"
          >
            {mine && <OpsIcon name="check" size={14} />}
            {text("My orders", "طلباتي")}
          </button>
        </div>
        <span className="ops-filter-sep" aria-hidden="true" />
        <div
          className="ops-status-tabs"
          role="radiogroup"
          aria-label={text("Order status", "حالة الطلب")}
        >
          {filters.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={status === value}
              onClick={() => selectStatus(value)}
              className={`ops-status-tab status-tab-${value || "all"}`}
            >
              {value
                ? staffLabels[value as StaffStatus][lang]
                : voided
                  ? text("All voided", "كل الملغاة")
                  : history
                    ? text("All history", "كل السجل")
                    : text("All active", "كل النشطة")}
              {!history && !voided && counts && (
                <span>
                  {num(
                    value
                      ? counts[value as "received" | "preparing" | "ready"]
                      : counts.active,
                  )}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="ops-order-controls">
          <div className="ops-control-field ops-order-search">
            <OpsIcon name="search" size={16} />
            <input
              type="search"
              maxLength={80}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label={text("Search orders", "البحث في الطلبات")}
              placeholder={text("Search…", "بحث…")}
            />
          </div>
          <select
            aria-label={
              history || voided
                ? text("History period", "فترة السجل")
                : text("Date filter", "تصفية التاريخ")
            }
            value={period}
            onChange={(e) => {
              const value = e.target.value;
              setPeriod(value);
              setPage(1);
              applyPeriod(value, setFrom, setTo, history || voided);
            }}
          >
            {!history && !voided && (
              <option value="all">{text("All dates", "كل التواريخ")}</option>
            )}
            <option value="today">{text("Today", "اليوم")}</option>
            <option value="yesterday">{text("Yesterday", "أمس")}</option>
            <option value="7d">{text("Last 7 days", "آخر ٧ أيام")}</option>
            <option value="30d">
              {text(
                history || voided
                  ? `Last ${HISTORY_DISPLAY_DAYS} days`
                  : "Last 30 days",
                history || voided
                  ? `آخر ${HISTORY_DISPLAY_DAYS} يوماً`
                  : "آخر ٣٠ يوماً",
              )}
            </option>
            <option value="custom">
              {text("Custom dates", "تواريخ مخصصة")}
            </option>
          </select>
          {period === "custom" && (
            <>
              <input
                type="date"
                aria-label={text("From", "من")}
                min={history || voided ? historyEarliestDate() : undefined}
                max={history || voided ? historyLatestDate() : undefined}
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPage(1);
                }}
              />
              <input
                type="date"
                aria-label={text("To", "إلى")}
                min={history || voided ? historyEarliestDate() : undefined}
                max={history || voided ? historyLatestDate() : undefined}
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPage(1);
                }}
              />
            </>
          )}
          {!history && !voided && (
            <button
              type="button"
              aria-pressed={unprinted}
              className="ops-unprinted-toggle"
              onClick={() => {
                setUnprinted((v) => !v);
                setPage(1);
              }}
            >
              <OpsIcon name="print" size={15} />
              {text("Not printed", "لم تُطبع")}
              {counts ? ` ${num(counts.unprinted)}` : ""}
            </button>
          )}
          {!history && !voided && (
            <button
              type="button"
              className="ops-quiet-button ops-icon-btn"
              aria-pressed={sound}
              aria-label={
                sound
                  ? text("Sound on", "الصوت مفعّل")
                  : text("Enable sound", "تفعيل الصوت")
              }
              onClick={onSound}
              title={
                sound
                  ? text("Sound on", "الصوت مفعّل")
                  : text("Enable sound", "تفعيل الصوت")
              }
            >
              <OpsIcon name={sound ? "sound" : "muted"} size={16} />
            </button>
          )}
          {!history && !voided && (
            <OrderSoundSettings
              settings={soundSettings}
              muted={!sound}
              onChange={onSoundSettings}
              onPreview={onPreviewSound}
            />
          )}
          {!history && !voided && (
            <button
              type="button"
              className="ops-quiet-button"
              aria-pressed={autoPrint}
              onClick={onAutoPrint}
            >
              {text(
                "Auto-print on this device",
                "طباعة تلقائية على هذا الجهاز",
              )}
            </button>
          )}
          <button
            type="button"
            className="ops-quiet-button ops-icon-btn"
            onClick={refresh}
            aria-label={text("Refresh", "تحديث")}
            title={text("Refresh", "تحديث")}
          >
            <OpsIcon name="refresh" size={16} />
          </button>
          {(history || voided) &&
            valid &&
            !(role !== "admin" && approvalToken) && (
              <a
                className="ops-export"
                href={`/api/admin/orders/export?${queryKey}`}
              >
                <OpsIcon name="export" size={15} />
                {text("Export CSV", "تصدير CSV")}
              </a>
            )}
        </div>
      </div>
      {!valid && (
        <p className="ops-inline-message" role="status">
          {history || voided
            ? text(
                `History shows the last ${HISTORY_DISPLAY_DAYS} days only. Older orders stay stored for audit.`,
                `يعرض السجل آخر ${HISTORY_DISPLAY_DAYS} يوماً فقط. تبقى الطلبات الأقدم محفوظة للتدقيق.`,
              )
            : text(
                "Choose a valid date range of up to 92 days.",
                "اختر فترة صحيحة لا تتجاوز ٩٢ يوماً.",
              )}
        </p>
      )}
      {error && (
        <div role="alert" className="staff-error">
          {error === "INVALID"
            ? text(
                "Check the filters and date range.",
                "تحقق من عوامل التصفية والفترة الزمنية.",
              )
            : text("Unable to load orders.", "تعذّر تحميل الطلبات.")}{" "}
          <button onClick={refresh}>{text("Retry", "إعادة المحاولة")}</button>
        </div>
      )}
      {!filteredData && !error && valid && (
        <div className="ops-orders-loading">
          <span className="ops-loading-dot" />
          {text("Loading your orders…", "جارٍ تحميل الطلبات…")}
        </div>
      )}
      <div
        className={`ops-order-workspace${detail ? " has-detail" : ""}${history || voided ? " is-history" : ""}`}
      >
        <div className="ops-order-queue">
          {filteredData?.rows.length === 0 && (
            <div className="ops-empty-panel ops-queue-empty">
              <span className="ops-empty-mark">
                <OpsIcon
                  name={history || voided ? "history" : "orders"}
                  size={36}
                />
              </span>
              <h2>
                {voided
                  ? text(
                      "No voided invoices in this period",
                      "لا توجد فواتير ملغاة في هذه الفترة",
                    )
                  : history
                    ? text(
                        "No closed orders in this period",
                        "لا توجد طلبات مغلقة في هذه الفترة",
                      )
                    : text(
                        "The kitchen is all caught up",
                        "كل الطلبات قيد المتابعة",
                      )}
              </h2>
              <p>
                {search || status || unprinted || hasDates || mine || surface
                  ? text(
                      "Try changing your filters.",
                      "جرّب تغيير عوامل التصفية.",
                    )
                  : voided
                    ? text(
                        "Voided invoices appear here as soon as an admin voids one.",
                        "ستظهر الفواتير الملغاة هنا فور إلغاء أحد المسؤولين لها.",
                      )
                    : history
                      ? text(
                          "Completed and cancelled orders appear here as soon as they close.",
                          "ستظهر الطلبات المكتملة والملغاة هنا فور إغلاقها.",
                        )
                      : text(
                          "New pickup orders will appear here automatically.",
                          "ستظهر طلبات الاستلام الجديدة هنا تلقائياً.",
                        )}
              </p>
            </div>
          )}
          {!history && !voided && filteredData && (
            <div className="staff-order-list ops-history-table ops-live-table">
              <table>
                <thead>
                  <tr>
                    <th>{text("Order", "الطلب")}</th>
                    <th>{text("Customer", "العميل")}</th>
                    <th>{text("Plate", "اللوحة")}</th>
                    <th>{text("Status", "الحالة")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredData.rows.map((row) => {
                    const group = staffStatus(row.status);
                    const b = branches.find((x) => x.slug === row.branchId);
                    const staffTicket = row.orderSurface === "staff";
                    const flags = [
                      !branch && b ? (ar ? b.nameAr : b.name) : "",
                      staffTicket ? text("Staff", "موظف") : "",
                      row.createdBy && staffTicket ? row.createdBy : "",
                      row.arrivedAt ? text("Arrived", "وصل") : "",
                      !row.printedAt ? text("Not printed", "لم تُطبع") : "",
                      row.hasNotes ? text("Notes", "ملاحظات") : "",
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <tr
                        key={row.id}
                        data-order-id={row.id}
                        className={`${detail === row.id ? "is-selected" : ""}${row.arrivedAt ? " is-arrived" : ""}`}
                        title={flags || undefined}
                        onClick={() => openOrder(row.id)}
                      >
                        <td data-label={text("Order", "الطلب")}>
                          <button
                            type="button"
                            className="ops-table-order"
                            dir="ltr"
                            onClick={(e) => {
                              e.stopPropagation();
                              openOrder(row.id);
                            }}
                          >
                            #{formatOrderNumber(row.orderNumber)}
                          </button>
                          {staffTicket && (
                            <span
                              className="ops-flag is-note"
                              aria-label={text("Staff", "موظف")}
                            >
                              S
                            </span>
                          )}
                          {!row.printedAt && (
                            <span
                              className="ops-flag"
                              aria-label={text("Not printed", "لم تُطبع")}
                            >
                              ·
                            </span>
                          )}
                          {row.hasNotes && (
                            <span
                              className="ops-flag is-note"
                              aria-label={text("Notes", "ملاحظات")}
                            >
                              !
                            </span>
                          )}
                          {now > 0 && (
                            <time
                              className="ops-order-arrival"
                              dateTime={row.createdAt}
                              dir="ltr"
                            >
                              {formatOrderArrival(
                                row.createdAt,
                                now,
                                lang,
                                "list",
                              )}
                            </time>
                          )}
                        </td>
                        <td
                          data-label={text("Customer", "العميل")}
                          className="ops-cell-clip"
                        >
                          {staffTicket
                            ? row.createdBy || text("Staff", "موظف")
                            : row.name}
                          {!branch && b ? (
                            <small>{ar ? b.nameAr : b.name}</small>
                          ) : null}
                          {staffTicket && row.createdBy ? (
                            <small>{text("Staff", "موظف")}</small>
                          ) : null}
                        </td>
                        <td data-label={text("Plate", "اللوحة")} dir="ltr">
                          {row.plate}
                        </td>
                        <td data-label={text("Status", "الحالة")}>
                          {row.arrivedAt ? (
                            <StatusBadge status="arrived">
                              {text("Arrived", "وصل")}
                            </StatusBadge>
                          ) : (
                            <StatusBadge status={group}>
                              {staffLabels[group][lang]}
                            </StatusBadge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {(history || voided) &&
            filteredData &&
            filteredData.rows.length > 0 && (
              <div className="staff-order-list ops-history-table">
                <table>
                  <thead>
                    <tr>
                      <th>{text("Order", "الطلب")}</th>
                      {!branch && <th>{text("Branch", "الفرع")}</th>}
                      <th>{text("Customer", "العميل")}</th>
                      <th>{text("Status", "الحالة")}</th>
                      <th>
                        {voided
                          ? text("Voided", "وقت الإلغاء")
                          : text("Closed", "وقت الإغلاق")}
                      </th>
                      <th>{text("Total", "الإجمالي")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredData.rows.map((row) => (
                      <tr
                        key={row.id}
                        data-order-id={row.id}
                        className={detail === row.id ? "is-selected" : ""}
                        onClick={() => openOrder(row.id)}
                      >
                        <td data-label={text("Order", "الطلب")}>
                          <button
                            type="button"
                            className="ops-table-order"
                            dir="ltr"
                            onClick={(e) => {
                              e.stopPropagation();
                              openOrder(row.id);
                            }}
                          >
                            #{formatOrderNumber(row.orderNumber)}
                          </button>
                        </td>
                        {!branch && (
                          <td data-label={text("Branch", "الفرع")}>
                            {ar
                              ? branches.find((b) => b.slug === row.branchId)
                                  ?.nameAr
                              : branches.find((b) => b.slug === row.branchId)
                                  ?.name}
                          </td>
                        )}
                        <td data-label={text("Customer", "العميل")}>
                          {row.name}
                          <small dir="ltr">{nationalPhone(row.phone)}</small>
                        </td>
                        <td data-label={text("Status", "الحالة")}>
                          <StatusBadge status={staffStatus(row.status)}>
                            {staffLabels[staffStatus(row.status)][lang]}
                          </StatusBadge>
                          {voided && (
                            <span className="ops-pay-badge is-voided">
                              {text("Voided", "ملغاة")}
                            </span>
                          )}
                        </td>
                        <td
                          data-label={
                            voided
                              ? text("Voided", "وقت الإلغاء")
                              : text("Closed", "وقت الإغلاق")
                          }
                        >
                          {formatQatarDateTime(
                            voided
                              ? (row.voidedAt ?? row.statusAt ?? row.createdAt)
                              : (row.statusAt ?? row.createdAt),
                          )}
                        </td>
                        <td data-label={text("Total", "الإجمالي")} dir="ltr">
                          {(row.totalMinor / 100).toFixed(2)}{" "}
                          {text("QAR", "ر.ق")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          {filteredData && (page > 1 || filteredData.more) && (
            <nav className="admin-pager">
              <button
                disabled={page === 1}
                onClick={() => setPage((v) => v - 1)}
              >
                {text("Previous", "السابق")}
              </button>
              <span>{num(page)}</span>
              <button
                disabled={!filteredData.more}
                onClick={() => setPage((v) => v + 1)}
              >
                {text("Next", "التالي")}
              </button>
            </nav>
          )}
        </div>
        {detail ? (
          <div className="ops-order-detail-pane">
            <OrderDetail
              key={detail}
              id={detail}
              role={role}
              menu={menu}
              closeOnTerminal={!history && !voided}
              onBack={() => setDetail(null)}
              onChange={refreshAll}
              refreshKey={revision}
              approvalToken={approvalToken}
            />
          </div>
        ) : (
          !history &&
          !voided &&
          Boolean(filteredData?.rows.length) && (
            <div className="ops-detail-placeholder">
              <span className="ops-empty-mark">
                <OpsIcon name="car" size={40} />
              </span>
              <h2>{text("Select an order", "اختر طلباً")}</h2>
              <p>
                {text(
                  "Items, car details, and the next kitchen action show here.",
                  "تظهر الأصناف وبيانات السيارة والإجراء التالي هنا.",
                )}
              </p>
            </div>
          )
        )}
      </div>
    </>
  );
}
