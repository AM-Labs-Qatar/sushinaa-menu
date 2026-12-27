"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import Image from "next/image";
import type { DietFilter, Dish } from "@/catalog/menu";
import type {
  Choice,
  ChoiceGroup as CatalogChoiceGroup,
  ChoiceValue,
  Extra,
  PieceCount,
  Selection,
} from "@/catalog/types";
import {
  cloneSelection,
  isOptionSelectedInValue,
  selectedChoiceIds,
  toggleChoiceGroup,
} from "@/catalog/choice-group";
import { useCart } from "@/ordering/cart";
import { useLocale } from "@/i18n/locale";
import { Button } from "@/components/ui/Button";
import {
  dishDescription,
  fieldLabel as getFieldLabel,
  pickName,
  sectionName as categoryName,
  type Lang,
} from "@/i18n/localize";
import { formatQar as money } from "@/lib/money";
import { useMenu } from "@/cms/context";
import { useSheetDismiss } from "@/lib/sheet-dismiss";
import {
  isSelectionComplete,
  photoPosition,
  sheetImageFor,
  preferredPieces,
  selectionForDiet,
  shownLeaf,
  shownPrice,
  unitPrice,
  type ShownPrice,
} from "@/ordering/price";
import { DietTags } from "./DietTags";
import { PhotoViewer } from "./PhotoViewer";
import { PriceShown } from "./PriceShown";

type Props = {
  dish: Dish;
  diet?: DietFilter;
  onClose: () => void;
  ordering?: boolean;
  initialEntries?: { sel: Selection; note: string }[];
  onSave?: (entries: { sel: Selection; note: string }[]) => void;
};

export function DishDetailSheet({
  dish,
  diet = "all",
  onClose,
  ordering = false,
  initialEntries,
  onSave,
}: Props) {
  const { add } = useCart();
  const { lang, t } = useLocale();
  const menu = useMenu();
  const formatQar = (n: number, l: Lang) => money(n, l, menu.settings);
  const sectionName = (id: string, l: Lang) =>
    categoryName(id, l, menu.categories);
  const [units, setUnits] = useState<Selection[]>(
    () => initialEntries?.map((e) => e.sel) ?? [selectionForDiet(dish, diet)],
  );
  const [activeUnit, setActiveUnit] = useState(0);
  const [notes, setNotes] = useState<string[]>(
    () => initialEntries?.map((e) => e.note) ?? [""],
  );
  const [justAdded, setJustAdded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  // The photo the full-screen viewer grows from, while it is open.
  const [viewFrom, setViewFrom] = useState<HTMLElement | null>(null);
  const addedTimer = useRef(0);
  const {
    sheetRef,
    backdropRef,
    trackPointer,
    movePointer,
    endPointer,
    requestClose,
  } = useSheetDismiss(true, onClose);

  useEffect(() => {
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") requestClose();
      if (
        ordering &&
        e.key === "Tab" &&
        sheetRef.current?.contains(document.activeElement)
      ) {
        const controls = Array.from(
          sheetRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
          ),
        ).filter((node) => node.getClientRects().length > 0);
        const first = controls[0],
          last = controls[controls.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (ordering && trigger?.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, [requestClose, ordering, sheetRef]);

  useEffect(() => () => window.clearTimeout(addedTimer.current), []);

  const current = dish;
  const shown = units[Math.min(activeUnit, units.length - 1)] ?? {};
  const total = units.reduce((sum, item) => sum + unitPrice(current, item), 0);
  const ready = units.every((item) => isSelectionComplete(current, item));
  const photo = sheetImageFor(current, shown);
  const patterned = photo.startsWith("/brand/");
  const featured = menu.categories.find(
    (c) => c.id === current.section,
  )?.featured;

  function setShown(next: Selection) {
    setUnits((prev) =>
      prev.map((item, index) => (index === activeUnit ? next : item)),
    );
  }

  function changeQty(next: number) {
    const count = Math.max(1, Math.min(20, next));
    setUnits((prev) => {
      if (count === prev.length) return prev;
      if (count < prev.length) return prev.slice(0, count);
      const seed = prev[prev.length - 1] ?? {};
      const extra = Array.from({ length: count - prev.length }, () =>
        cloneSelection(seed),
      );
      return [...prev, ...extra];
    });
    setNotes((prev) =>
      Array.from({ length: count }, (_, index) => prev[index] ?? ""),
    );
    setActiveUnit((index) => Math.min(index, count - 1));
  }

  function onAdd() {
    if (!ready || justAdded) return;
    if (onSave)
      onSave(units.map((sel, index) => ({ sel, note: notes[index] ?? "" })));
    else
      units.forEach((item, index) =>
        add(current.id, item, 1, notes[index] ?? ""),
      );
    setJustAdded(true);
    window.clearTimeout(addedTimer.current);
    addedTimer.current = window.setTimeout(() => requestClose(), 280);
  }

  function onPointerDown(e: PointerEvent) {
    const sheet = sheetRef.current;
    if (!sheet) return;
    const target = e.target as HTMLElement;
    const onGrab = Boolean(target.closest(".sheet-grab, .detail-photo-wrap"));
    const onControl = Boolean(
      target.closest("button, a, input, textarea, label"),
    );
    if (onControl && !onGrab) return;
    if (!onGrab && sheet.scrollTop > 2) return;
    trackPointer(e);
  }

  return (
    <div className="sheet-root">
      <button
        ref={backdropRef}
        type="button"
        className="sheet-backdrop"
        aria-label={t.closeDetails}
        onClick={requestClose}
      />
      <div
        ref={sheetRef}
        className="detail-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-title"
        onPointerDown={onPointerDown}
        onPointerMove={movePointer}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
      >
        <div className="detail-photo-wrap">
          <div className="sheet-grab" aria-hidden="true" />
          {patterned ? (
            <div
              className="detail-photo dish-photo-pattern"
              style={{ backgroundImage: `url(${photo})` }}
              aria-hidden="true"
            />
          ) : (
            <Image
              src={photo}
              alt={
                (lang === "ar" ? current.imageAltAr : current.imageAlt) ||
                `${pickName(current, lang)}. ${dishDescription(current, lang)}`
              }
              fill
              sizes="(max-width: 430px) 100vw, 430px"
              unoptimized
              className="detail-photo"
              style={{ objectPosition: photoPosition(current, photo) }}
            />
          )}
          {!patterned && (
            <button
              type="button"
              className="detail-photo-open"
              aria-label={pickName(current, lang)}
              aria-haspopup="dialog"
              onClick={(e) => setViewFrom(e.currentTarget.parentElement)}
            />
          )}
        </div>
        {viewFrom && (
          <PhotoViewer
            src={photo}
            alt={pickName(current, lang)}
            closeLabel={t.close}
            from={viewFrom}
            onClose={() => setViewFrom(null)}
          />
        )}
        <header className="detail-kicker-row">
          <p
            className={
              featured ? "ticket-kicker ticket-kicker-new" : "ticket-kicker"
            }
          >
            {featured ? t.newOnMenu : sectionName(current.section, lang)}
          </p>
          <button
            ref={closeRef}
            type="button"
            className="ticket-close"
            onClick={requestClose}
          >
            {t.close}
          </button>
        </header>
        <div className="detail-title-row">
          <div>
            <h2 id="detail-title" className="ticket-title">
              {pickName(current, lang)}
            </h2>
          </div>
          <p className="detail-unit" aria-live="polite">
            <PriceShown price={shownPrice(current, shown)} />
          </p>
        </div>
        <DietTags tags={current.tags} />
        <p className="detail-desc">{dishDescription(current, lang)}</p>

        {units.length > 1 ? (
          <div className="unit-picks">
            <p className="choice-label">{t.eachOne}</p>
            <div className="choice-row" role="tablist" aria-label={t.eachOne}>
              {units.map((item, index) => {
                const on = index === activeUnit;
                const done = isSelectionComplete(current, item);
                return (
                  <button
                    key={index}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-label={t.itemNumber(index + 1)}
                    className={`opt ${on ? "opt-on" : ""} ${done ? "" : "opt-spicy"}`}
                    onClick={() => setActiveUnit(index)}
                  >
                    {index + 1}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <Configurator dish={current} sel={shown} setSel={setShown} />

        <label className="order-comment">
          <span>
            {units.length > 1
              ? `${t.comment} · ${t.itemNumber(activeUnit + 1)}`
              : t.comment}
          </span>
          <textarea
            value={notes[activeUnit] ?? ""}
            maxLength={400}
            rows={3}
            placeholder={t.commentPlaceholder}
            onChange={(e) =>
              setNotes((prev) =>
                prev.map((note, index) =>
                  index === activeUnit ? e.target.value : note,
                ),
              )
            }
          />
        </label>
        <div className="detail-foot">
          <div className="line-qty">
            <button
              type="button"
              className="qty-btn"
              aria-label={t.fewer}
              disabled={units.length <= 1}
              onClick={() => changeQty(units.length - 1)}
            >
              −
            </button>
            <span className="qty-num" aria-live="polite">
              {units.length}
            </span>
            <button
              type="button"
              className="qty-btn"
              aria-label={t.more}
              onClick={() => changeQty(units.length + 1)}
            >
              +
            </button>
          </div>
          <Button
            type="button"
            size="detail"
            className={`detail-add${justAdded ? " detail-add-done" : ""}`}
            onClick={onAdd}
            disabled={!ready}
          >
            {justAdded
              ? onSave
                ? lang === "ar"
                  ? "تم الحفظ"
                  : "Saved"
                : t.added
              : `${onSave ? (lang === "ar" ? "حفظ التغييرات" : "Save changes") : t.addToOrder} · ${formatQar(total, lang)}`}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Configurator({
  dish,
  sel,
  setSel,
}: {
  dish: Dish;
  sel: Selection;
  setSel: (s: Selection) => void;
}) {
  const { lang, t } = useLocale();
  const menu = useMenu();
  const fieldLabel = (s: string, l: Lang) => getFieldLabel(s, l, menu.fields);
  const kind = dish.kind;
  const label = (name: string) => fieldLabel(name, lang);
  const named = <
    T extends { id: string; name: string; nameAr?: string; spicy?: boolean },
  >(
    items: T[],
  ) => items.map((item) => ({ ...item, name: pickName(item, lang) }));
  const extras = kind.type === "addons" ? kind.extras : dish.extras;

  return (
    <div className="config">
      {kind.type === "sauce-price" ? (
        <ChoiceRow
          label={label("Sauce")}
          options={kind.sauces.map((s) => ({
            id: s.id,
            name: pickName(s, lang),
            price: shownLeaf(s.priceQar, s.saleQar),
            spicy: s.spicy,
          }))}
          value={sel.sauce}
          onChange={(id) => setSel({ ...sel, sauce: id })}
        />
      ) : null}

      {kind.type === "spicy-toggle" ? (
        <ChoiceRow
          label={label("Heat")}
          options={[
            {
              id: "spicy",
              name: t.spicy,
              price: shownLeaf(kind.spicyQar, kind.spicySaleQar),
              spicy: true,
            },
            {
              id: "mild",
              name: t.regular,
              price: shownLeaf(kind.mildQar, kind.mildSaleQar),
            },
          ]}
          value={sel.spicy ? "spicy" : "mild"}
          onChange={(id) => setSel({ ...sel, spicy: id === "spicy" })}
        />
      ) : null}

      {kind.type === "roll" ? (
        <>
          {kind.proteins.length > 1 ? (
            <ChoiceRow
              label={label("Protein")}
              options={kind.proteins.map((p) => {
                const pieces = sel.pieces ?? preferredPieces(p.prices);
                const charge = p.prices[pieces];
                return {
                  id: p.id,
                  name: pickName(p, lang),
                  price:
                    charge != null
                      ? shownLeaf(charge, p.saleQar?.[String(pieces)])
                      : undefined,
                  spicy: p.spicy,
                };
              })}
              value={sel.protein}
              onChange={(id) => {
                const protein = kind.proteins.find((p) => p.id === id);
                if (!protein) return;
                const pieces =
                  sel.pieces && protein.prices[sel.pieces] != null
                    ? sel.pieces
                    : preferredPieces(protein.prices);
                setSel({ ...sel, protein: id, pieces });
              }}
            />
          ) : null}
          <ChoiceRow
            label={label("Pieces")}
            options={pieceOptions(
              kind.proteins.find((p) => p.id === sel.protein) ??
                kind.proteins[0],
            ).map((n) => {
              const protein =
                kind.proteins.find((p) => p.id === sel.protein) ??
                kind.proteins[0];
              return {
                id: String(n),
                name: `${n}`,
                price: shownLeaf(
                  protein.prices[n] ?? 0,
                  protein.saleQar?.[String(n)],
                ),
              };
            })}
            value={sel.pieces != null ? String(sel.pieces) : undefined}
            onChange={(id) =>
              setSel({ ...sel, pieces: Number(id) as PieceCount })
            }
          />
          {kind.topping ? (
            <ChoiceGroupControl
              group={kind.topping}
              value={sel.topping}
              onChange={(topping) => setSel({ ...sel, topping })}
            />
          ) : null}
          {kind.style ? (
            <ChoiceGroupControl
              group={kind.style}
              value={sel.style}
              onChange={(style) => setSel({ ...sel, style })}
            />
          ) : null}
        </>
      ) : null}

      {kind.type === "deal-box" ? (
        <>
          <ChoiceRow
            label={label("Starter")}
            options={named(kind.starters)}
            value={sel.starter}
            onChange={(id) => setSel({ ...sel, starter: id })}
          />
          <ChoiceRow
            label={label("Sushi")}
            options={named(kind.sushi)}
            value={sel.sushi}
            onChange={(id) => setSel({ ...sel, sushi: id })}
          />
        </>
      ) : null}

      {kind.type === "party-box" ? (
        <PartyStarters
          options={kind.starters}
          selected={sel.starters ?? []}
          min={kind.starterMin}
          max={kind.starterMax}
          onChange={(starters) => setSel({ ...sel, starters })}
        />
      ) : null}

      {kind.type === "size-price" ? (
        <>
          {kind.flavors ? (
            <ChoiceGroupControl
              group={kind.flavors}
              value={sel.flavor}
              onChange={(flavor) => setSel({ ...sel, flavor })}
            />
          ) : null}
          <ChoiceRow
            label={label("Size")}
            options={kind.sizes.map((s) => ({
              id: s.id,
              name: pickName(s, lang),
              price: shownLeaf(s.priceQar, s.saleQar),
            }))}
            value={sel.size}
            onChange={(id) => setSel({ ...sel, size: id })}
          />
        </>
      ) : null}

      {kind.type === "addons" && kind.spicyOptional ? (
        <ChoiceRow
          label={label("Heat")}
          options={[
            { id: "spicy", name: t.spicy, spicy: true },
            { id: "mild", name: t.regular },
          ]}
          value={sel.spicy ? "spicy" : "mild"}
          onChange={(id) => setSel({ ...sel, spicy: id === "spicy" })}
        />
      ) : null}

      {kind.type === "addons"
        ? kind.freeChoices?.map((g) => (
            <ChoiceGroupControl
              key={g.id}
              group={g}
              value={sel[g.id]}
              onChange={(val) => setSel({ ...sel, [g.id]: val })}
            />
          ))
        : null}

      {kind.type === "addons" && kind.includedPicks ? (
        <IncludedPicks
          label={pickName(kind.includedPicks, lang)}
          note={t.saucesIncluded}
          options={kind.includedPicks.options}
          selected={sel.picks ?? []}
          max={kind.includedPicks.max}
          onChange={(picks) => setSel({ ...sel, picks })}
        />
      ) : null}

      {dish.freeDips?.length ? (
        <ChoiceRow
          label={label("Dip")}
          options={named(dish.freeDips)}
          value={selectedChoiceIds(sel.dip)[0]}
          onChange={(id) => setSel({ ...sel, dip: id })}
        />
      ) : null}

      {extras?.length ? (
        <ExtraList
          extras={extras}
          selected={sel.extras ?? []}
          onToggle={(id) => {
            const cur = sel.extras ?? [];
            setSel({
              ...sel,
              extras: cur.includes(id)
                ? cur.filter((x) => x !== id)
                : [...cur, id],
            });
          }}
        />
      ) : null}
    </div>
  );
}

function ChoiceGroupControl({
  group,
  value,
  onChange,
}: {
  group: CatalogChoiceGroup;
  value: ChoiceValue | undefined;
  onChange: (next: ChoiceValue | undefined) => void;
}) {
  const { lang } = useLocale();
  const label = pickName(group, lang);
  if (!group.multiple) {
    return (
      <ChoiceRow
        label={label}
        options={group.options.map((opt) => ({
          id: opt.id,
          name: pickName(opt, lang),
          spicy: opt.spicy,
        }))}
        value={selectedChoiceIds(value)[0]}
        onChange={(id) => onChange(toggleChoiceGroup(group, value, id))}
      />
    );
  }
  return (
    <div className="choice-block">
      <div className="choice-head">
        <p className="choice-label">{label}</p>
      </div>
      <p className="choice-note">
        {lang === "ar" ? "يمكن اختيار أكثر من واحد" : "Select one or more"}
      </p>
      <div className="choice-row" role="group" aria-label={label}>
        {group.options.map((opt) => {
          const on = isOptionSelectedInValue(value, opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              role="checkbox"
              data-opt={opt.id}
              aria-checked={on}
              className={`opt ${on ? "opt-on" : ""} ${opt.spicy ? "opt-spicy" : ""}`}
              onClick={() => onChange(toggleChoiceGroup(group, value, opt.id))}
            >
              <span>{pickName(opt, lang)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function pieceOptions(protein: {
  prices: Partial<Record<PieceCount, number>>;
}): PieceCount[] {
  return ([4, 6, 8, 12, 24] as PieceCount[]).filter(
    (n) => protein.prices[n] != null,
  );
}

function ChoiceRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; name: string; price?: ShownPrice; spicy?: boolean }[];
  value?: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="choice-block">
      <div className="choice-head">
        <p className="choice-label">{label}</p>
      </div>
      <div className="choice-row" role="radiogroup" aria-label={label}>
        {options.map((opt) => {
          const on = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              data-opt={opt.id}
              aria-checked={on}
              className={`opt ${on ? "opt-on" : ""} ${opt.spicy ? "opt-spicy" : ""}`}
              onClick={() => onChange(opt.id)}
            >
              <span>{opt.name}</span>
              {opt.price ? (
                <em>
                  <PriceShown price={opt.price} />
                </em>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PartyStarters({
  options,
  selected,
  min,
  max,
  onChange,
}: {
  options: Choice[];
  selected: string[];
  min: number;
  max: number;
  onChange: (ids: string[]) => void;
}) {
  const { lang, t } = useLocale();
  const menu = useMenu();
  const fieldLabel = (s: string, l: Lang) => getFieldLabel(s, l, menu.fields);
  const show = (opt: Choice) => pickName(opt, lang);
  if (max <= 1) {
    return (
      <ChoiceRow
        label={fieldLabel("Starter", lang)}
        options={options.map((opt) => ({
          id: opt.id,
          name: show(opt),
          spicy: opt.spicy,
        }))}
        value={selected[0]}
        onChange={(id) => onChange([id])}
      />
    );
  }

  const counts = new Map<string, number>();
  for (const id of selected) counts.set(id, (counts.get(id) ?? 0) + 1);
  const total = selected.length;
  const note =
    total === 0
      ? `${t.pick} ${min === max ? max : `${min} ${t.or} ${max}`}`
      : t.ofCount(total, max);

  function toggle(id: string) {
    const count = counts.get(id) ?? 0;
    if (count === 0) {
      if (total >= max) return;
      onChange([...selected, id]);
      return;
    }
    if (count === 1 && total < max) {
      onChange([...selected, id]);
      return;
    }
    onChange(selected.filter((item) => item !== id));
  }

  return (
    <div className="starter-picks">
      <div className="choice-head">
        <p className="choice-label">{fieldLabel("Starters", lang)}</p>
      </div>
      <p className="choice-note" aria-live="polite">
        {note}
      </p>
      <div className="choice-row">
        {options.map((opt) => {
          const count = counts.get(opt.id) ?? 0;
          const name = show(opt);
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={count > 0}
              aria-label={count > 1 ? `${name} × ${count}` : name}
              className={`opt opt-line ${count > 0 ? "opt-on" : ""} ${opt.spicy ? "opt-spicy" : ""}`}
              disabled={count === 0 && total >= max}
              onClick={() => toggle(opt.id)}
            >
              <span>{name}</span>
              {count > 1 ? <span className="opt-times">× {count}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function IncludedPicks({
  label,
  note,
  options,
  selected,
  max,
  onChange,
}: {
  label: string;
  note: string;
  options: Choice[];
  selected: string[];
  max: number;
  onChange: (ids: string[]) => void;
}) {
  const { lang, t } = useLocale();
  const counts = new Map<string, number>();
  for (const id of selected) counts.set(id, (counts.get(id) ?? 0) + 1);
  const total = selected.length;

  function toggle(id: string) {
    const count = counts.get(id) ?? 0;
    if (count === 0) {
      if (total >= max) return;
      onChange([...selected, id]);
      return;
    }
    if (count === 1 && total < max) {
      onChange([...selected, id]);
      return;
    }
    onChange(selected.filter((item) => item !== id));
  }

  return (
    <div className="choice-block">
      <div className="choice-head">
        <p className="choice-label">{label}</p>
      </div>
      <p className="choice-note" aria-live="polite">
        {total === 0 ? note : t.ofCount(total, max)}
      </p>
      <div className="choice-row" role="group" aria-label={label}>
        {options.map((opt) => {
          const count = counts.get(opt.id) ?? 0;
          const name = pickName(opt, lang);
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={count > 0}
              aria-label={count > 1 ? `${name} × ${count}` : name}
              className={`opt opt-line ${count > 0 ? "opt-on" : ""} ${opt.spicy ? "opt-spicy" : ""}`}
              disabled={count === 0 && total >= max}
              onClick={() => toggle(opt.id)}
            >
              <span>{name}</span>
              {count > 1 ? <span className="opt-times">× {count}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ExtraList({
  extras,
  selected,
  onToggle,
}: {
  extras: Extra[];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const { lang } = useLocale();
  const menu = useMenu();
  const fieldLabel = (s: string, l: Lang) => getFieldLabel(s, l, menu.fields);
  return (
    <div className="choice-block">
      <div className="choice-head">
        <p className="choice-label">{fieldLabel("Add-ons", lang)}</p>
      </div>
      <div className="extra-list">
        {extras.map((ex) => {
          const on = selected.includes(ex.id);
          return (
            <label key={ex.id} className={`extra ${on ? "extra-on" : ""}`}>
              <input
                type="checkbox"
                checked={on}
                onChange={() => onToggle(ex.id)}
              />
              <span>{pickName(ex, lang)}</span>
              <em>
                <PriceShown price={shownLeaf(ex.priceQar, ex.saleQar)} plus />
              </em>
            </label>
          );
        })}
      </div>
    </div>
  );
}
