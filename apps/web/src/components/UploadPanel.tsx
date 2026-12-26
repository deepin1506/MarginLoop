// Upload two months, check which column is which, answer what the sheet can't, then calculate.
// Nothing is calculated until the seller presses "Looks right".

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "../api";
import { count } from "../format";
import { currentLang, isTranslated, t, tr } from "../i18n";
import { BusyButton, RowBones, Spinner } from "./loading";

interface Tab {
  name: string;
  headerRow: number;
  rowCount: number;
  columns: { column: string; samples: string[] }[];
}
interface UploadedFile {
  fileId: string;
  name: string;
  tabs: Tab[];
}
interface Slot {
  file: UploadedFile;
  tab: string;
}
interface Field {
  key: string;
  label: string;
  help: string;
  ifMissing: "required" | "ask" | "zero" | "single";
}
interface Options {
  fields: Field[];
  boxes: { boxCode: string; description: string; size: string }[];
}
type Mapping = Record<string, string | null>;
type ValueField = "zone" | "status" | "return_condition" | "box_code";
interface Suggestion {
  mapping: Mapping;
  reasons: Record<string, string>;
  values: Record<ValueField, Record<string, string>>;
  by: { kind: "gemini" | "names"; model?: string };
  notice?: string;
}
interface Inspection {
  skus: { value: string; count: number }[];
  values: Record<ValueField, { value: string; count: number; guess: string | null }[]>;
  quantities: string[];
  weightUnit: "kg" | "g";
}
interface Problem {
  message: string;
  details: string[];
  /** Shown as a "Try again" button. */
  retry?: () => void;
}

const MEANINGS: Record<Exclude<ValueField, "box_code">, [string, string][]> = {
  zone: [["local", "Local"], ["regional", "Regional"], ["national", "National"]],
  status: [["delivered", "Delivered"], ["returned", "Returned"], ["pending", "Not settled yet"], ["leave_out", "Leave out (cancelled)"]],
  return_condition: [["restockable", "Can be resold"], ["damaged", "Can't be resold"], ["none", "Not a return"]],
};
const VALUE_FIELDS: ValueField[] = ["zone", "status", "return_condition", "box_code"];
const MISSING_CHOICE = { required: "Choose a column", ask: "Not in my sheet", zero: "Not in my sheet (₹0)", single: "Only one product" };
const MAX_BYTES = 5 * 1024 * 1024;

const toProblem = (e: unknown, retry?: () => void): Problem => ({
  retry,
  message: messageOf(e),
  details: e instanceof ApiError && Array.isArray(e.details) ? e.details.map(String) : [],
});
const refOf = (s: Slot) => ({ fileId: s.file.fileId, tab: s.tab });
const tabOf = (s: Slot) => s.file.tabs.find((x) => x.name === s.tab)!;

export function UploadPanel({ onDone, onCancel }: { onDone: (datasetId: string) => void; onCancel: () => void }) {
  const [options, setOptions] = useState<Options | null>(null);
  const [slots, setSlots] = useState<[Slot | null, Slot | null]>([null, null]);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [chosenSku, setSku] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({}); // "field:value" → meaning
  const [weightUnit, setWeightUnit] = useState<"kg" | "g" | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [tries, setTries] = useState({ options: 0, suggest: 0, inspect: 0 });
  const heading = useRef<HTMLHeadingElement>(null);
  const problemBox = useRef<HTMLDivElement>(null);

  const [first, second] = slots;
  const firstKey = first ? `${first.file.fileId}:${first.tab}` : null;
  const secondKey = second ? `${second.file.fileId}:${second.tab}` : null;
  const sku = mapping?.sku ? (chosenSku ?? inspection?.skus[0]?.value ?? null) : null;

  useEffect(() => {
    heading.current?.focus();
  }, []);
  const retry = (step: keyof typeof tries) => () => {
    setProblem(null);
    setTries((n) => ({ ...n, [step]: n[step] + 1 }));
  };
  useEffect(() => {
    const stop = new AbortController();
    api.get<Options>("/api/uploads/options", stop.signal).then(setOptions, (e) => !stop.signal.aborted && setProblem(toProblem(e, retry("options"))));
    return () => stop.abort();
  }, [tries.options]);

  // Nothing here is saved until "Looks right", so the browser asks before a refresh throws it away.
  const started = first !== null || second !== null;
  useEffect(() => {
    if (!started) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [started]);
  useEffect(() => {
    if (problem) problemBox.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [problem]);

  // The first sheet decides the columns. The second must be the same kind of report.
  useEffect(() => {
    if (!first) return;
    let stale = false;
    setSuggestion(null);
    setMapping(null);
    setInspection(null);
    setChosen({});
    setSku(null);
    api.post<Suggestion>("/api/uploads/suggest", { sheet: refOf(first) }).then(
      (s) => {
        if (stale) return;
        setSuggestion(s);
        setMapping(s.mapping);
      },
      (e) => !stale && setProblem(toProblem(e, retry("suggest"))),
    );
    return () => void (stale = true);
  }, [firstKey, tries.suggest]);

  useEffect(() => {
    if (!first || !second || !mapping) return;
    let stale = false;
    api.post<Inspection>("/api/uploads/inspect", { sheets: [refOf(first), refOf(second)], mapping, sku: chosenSku }).then(
      (i) => {
        if (stale) return;
        setInspection(i);
        setProblem(null); // the seller has fixed whatever it was about
      },
      (e) => !stale && setProblem(toProblem(e, retry("inspect"))),
    );
    return () => void (stale = true);
  }, [firstKey, secondKey, mapping, chosenSku, tries.inspect]);

  const setSlot = (i: 0 | 1, slot: Slot | null) => setSlots((s) => (i === 0 ? [slot, s[1]] : [s[0], slot]));

  const pickFile = async (i: 0 | 1, file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    if (file.size > MAX_BYTES) return setProblem({ message: `${file.name} is over 5 MB. Export one month at a time.`, details: [] });
    setBusy(`file${i}`);
    try {
      const f = await api.upload<UploadedFile>("/api/uploads/files", file);
      setSlot(i, { file: f, tab: f.tabs[0]!.name });
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(null);
    }
  };

  const meaning = useCallback(
    (field: ValueField, value: string, guess: string | null) => chosen[`${field}:${value}`] ?? suggestion?.values[field][value] ?? guess ?? "",
    [chosen, suggestion],
  );

  // What still has to be answered, in the seller's words.
  const todo: string[] = [];
  const num = (key: string) => (answers[key]?.trim() ? Number(answers[key]) : NaN);
  if (mapping && options && inspection) {
    for (const f of options.fields) {
      if (f.ifMissing === "required" && !mapping[f.key]) todo.push(f.key === "zone" ? t("a delivery zone column (it can't be guessed)") : t("the “{label}” column", { label: tr(f.label) }));
    }
    for (const f of VALUE_FIELDS) if (mapping[f] && inspection.values[f].some((v) => !meaning(f, v.value, v.guess))) todo.push(t("what the “{label}” words mean", { label: tr(options.fields.find((x) => x.key === f)!.label) }));
    if (!(num("unitCost") >= 0)) todo.push(t("your cost for one unit"));
    if (!mapping.list_price && !(num("listPrice") > 0)) todo.push(t("the list price"));
    if (!mapping.box_code && !answers.boxCode) todo.push(t("your box"));
    if (!mapping.dead_weight_kg && inspection.quantities.some((q) => !(num(`weight:${q}`) > 0))) todo.push(t("the packed weights"));
    if (!mapping.return_condition && !answers.returnCondition) todo.push(t("whether returns can be resold"));
  }

  const calculate = async () => {
    if (!first || !second || !mapping || !inspection) return;
    setBusy("calculate");
    setProblem(null);
    const values = Object.fromEntries(
      VALUE_FIELDS.map((f) => [f, Object.fromEntries(inspection.values[f].map((v) => [v.value, meaning(f, v.value, v.guess)]))]),
    );
    try {
      const res = await api.post<{ datasetId: string }>("/api/uploads", {
        sheets: [refOf(first), refOf(second)],
        mapping,
        values,
        sku,
        weightUnit: weightUnit ?? inspection.weightUnit,
        answers: {
          unitCost: num("unitCost"),
          listPrice: mapping.list_price ? undefined : num("listPrice"),
          boxCode: mapping.box_code ? undefined : answers.boxCode,
          weights: mapping.dead_weight_kg ? undefined : Object.fromEntries(inspection.quantities.map((q) => [q, num(`weight:${q}`)])),
          returnCondition: mapping.return_condition ? undefined : answers.returnCondition,
        },
      });
      onDone(res.datasetId);
    } catch (e) {
      setProblem(toProblem(e));
      if (e instanceof ApiError && e.status === 410) setSlots([null, null]);
      setBusy(null);
    }
  };

  const answer = (key: string) => ({
    value: answers[key] ?? "",
    onChange: (e: { target: { value: string } }) => setAnswers((a) => ({ ...a, [key]: e.target.value })),
  });

  return (
    <section className="card upload" aria-labelledby="upload-title">
      <div className="upload-top">
        <h1 id="upload-title" ref={heading} tabIndex={-1}>{t("Use your own sheets")}</h1>
        <button onClick={onCancel}>{t("Cancel")}</button>
      </div>
      <p className="muted">
        {t("Upload the order and payout report for two different months, one row per order.")}{" "}
        {t("MarginLoop reads the numbers itself. Gemini only sees the column names and a few sample values, with anything that looks like buyer details left out.")}
      </p>

      <div className="slots">
        {([0, 1] as const).map((i) => {
          const slot = slots[i];
          return (
            <div className="slot" key={i}>
              <h3>{i === 0 ? t("One month") : t("Another month")}</h3>
              <label className="file">
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  disabled={!!busy}
                  onChange={(e) => {
                    void pickFile(i, e.target.files?.[0]);
                    e.target.value = ""; // lets the same file be chosen again after fixing it
                  }}
                />
                <span>{busy === `file${i}` ? <><Spinner /> {t("Reading…")}</> : slot ? t("Choose a different file") : t("Choose an Excel or CSV file")}</span>
              </label>
              {i === 1 && !slot && first && first.file.tabs.length > 1 && (
                <button className="link" onClick={() => setSlot(1, { file: first.file, tab: first.file.tabs.find((x) => x.name !== first.tab)!.name })}>
                  {t("Use another tab of {file}", { file: first.file.name })}
                </button>
              )}
              {slot && (
                <>
                  <p className="slot-name"><b>{slot.file.name}</b></p>
                  {slot.file.tabs.length > 1 && (
                    <label>
                      {t("Tab")}{" "}
                      <select value={slot.tab} onChange={(e) => setSlot(i, { ...slot, tab: e.target.value })}>
                        {slot.file.tabs.map((x) => <option key={x.name}>{x.name}</option>)}
                      </select>
                    </label>
                  )}
                  <p className="muted small">{t("{n} rows. Column names found on row {row}.", { n: count(tabOf(slot).rowCount), row: tabOf(slot).headerRow })}</p>
                </>
              )}
            </div>
          );
        })}
      </div>

      {first && !suggestion && !problem && (
        <>
          <p className="muted waiting" role="status"><Spinner /> {t("Matching your columns. This can take up to 45 seconds…")}</p>
          <RowBones rows={6} />
        </>
      )}

      {first && suggestion && mapping && options && (
        <>
          <h2>{t("Check the columns")}</h2>
          {suggestion.notice && <p className="badge warn">{tr(suggestion.notice)}</p>}
          <p className="muted small">
            {suggestion.by.kind === "gemini" ? t("Suggested by Gemini ({model}).", { model: suggestion.by.model ?? "" }) : t("Matched by column name, without AI.")} {t("Change anything that looks wrong.")}
          </p>
          <div className="map" role="table" aria-label={t("Columns")}>
            {options.fields.map((f) => {
              const column = mapping[f.key] ?? "";
              const samples = tabOf(first).columns.find((c) => c.column === column)?.samples ?? [];
              return (
                <div className={`map-row${f.ifMissing === "required" && !column ? " needs" : ""}`} role="row" key={f.key}>
                  <div role="cell">
                    <b id={`f-${f.key}`}>{tr(f.label)}</b>
                    <div className="muted small">{tr(f.help)}</div>
                  </div>
                  <div role="cell">
                    <select aria-labelledby={`f-${f.key}`} value={column} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value || null })}>
                      <option value="">{t(MISSING_CHOICE[f.ifMissing])}</option>
                      {tabOf(first).columns.map((c) => <option key={c.column}>{c.column}</option>)}
                    </select>
                    {f.key === "dead_weight_kg" && column && inspection && (
                      <select aria-label={t("Weight unit")} value={weightUnit ?? inspection.weightUnit} onChange={(e) => setWeightUnit(e.target.value as "kg" | "g")}>
                        <option value="kg">{t("in kg")}</option>
                        <option value="g">{t("in grams")}</option>
                      </select>
                    )}
                  </div>
                  <div role="cell" className="muted small">
                    {samples.length > 0 && <div className="samples">{samples.join(" · ")}</div>}
                    {column && column === suggestion.mapping[f.key] && (currentLang() === "en" || isTranslated(suggestion.reasons[f.key] ?? "")) && tr(suggestion.reasons[f.key] ?? "")}
                  </div>
                </div>
              );
            })}
          </div>
          {!second && <p className="badge warn">{t("Add another month to continue. MarginLoop explains what changed between two months.")}</p>}
        </>
      )}

      {first && second && mapping && !inspection && !problem && (
        <p className="muted waiting" role="status"><Spinner /> {t("Reading both months…")}</p>
      )}

      {first && second && mapping && options && inspection && (
        <>
          {mapping.sku && inspection.skus.length > 1 && (
            <label className="ask">
              <b>{t("Which product?")}</b>
              <span className="muted small">{t("MarginLoop looks at one product at a time.")}</span>
              <select value={sku ?? ""} onChange={(e) => setSku(e.target.value)}>
                {inspection.skus.map((s) => <option key={s.value} value={s.value}>{s.value} ({count(s.count)})</option>)}
              </select>
            </label>
          )}

          {VALUE_FIELDS.some((f) => mapping[f] && inspection.values[f].length > 0) && <h2>{t("Check what the words mean")}</h2>}
          <div className="values">
            {VALUE_FIELDS.filter((f) => mapping[f] && inspection.values[f].length > 0).map((f) => (
              <fieldset key={f}>
                <legend>{tr(options.fields.find((x) => x.key === f)!.label)}</legend>
                {inspection.values[f].map((v) => {
                  const m = meaning(f, v.value, v.guess);
                  return (
                    <label key={v.value} className={m ? "" : "needs"}>
                      <span>{v.value} <span className="muted small">({count(v.count)})</span></span>
                      <select value={m} onChange={(e) => setChosen((c) => ({ ...c, [`${f}:${v.value}`]: e.target.value }))}>
                        <option value="">{t("Choose…")}</option>
                        {(f === "box_code" ? options.boxes.map((b) => [b.boxCode, `${b.boxCode} (${b.size})`]) : MEANINGS[f]).map(([k, label]) => (
                          <option key={k} value={k}>{tr(label!)}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </div>

          <h2>{t("Tell us what the sheet doesn't say")}</h2>
          <div className="asks">
            <label className="ask">
              <b>{t("Your cost for one unit (₹)")}</b>
              <span className="muted small">{t("What you pay to make or buy it. The marketplace doesn't know this.")}</span>
              <input type="number" inputMode="decimal" min="0" step="any" {...answer("unitCost")} />
            </label>
            {!mapping.list_price && (
              <label className="ask">
                <b>{t("List price of one unit (₹)")}</b>
                <span className="muted small">{t("Before any discount. Used for every order.")}</span>
                <input type="number" inputMode="decimal" min="0" step="any" {...answer("listPrice")} />
              </label>
            )}
            {!mapping.box_code && (
              <label className="ask">
                <b>{t("Which box is closest to yours?")}</b>
                <span className="muted small">{t("These are MarginLoop's sample boxes. Used for every order.")}</span>
                <select {...answer("boxCode")}>
                  <option value="">{t("Choose…")}</option>
                  {options.boxes.map((b) => <option key={b.boxCode} value={b.boxCode}>{b.boxCode}: {tr(b.description)}</option>)}
                </select>
              </label>
            )}
            {!mapping.return_condition && (
              <label className="ask">
                <b>{t("Can you usually resell returned items?")}</b>
                <span className="muted small">{t("Used for every return.")}</span>
                <select {...answer("returnCondition")}>
                  <option value="">{t("Choose…")}</option>
                  <option value="restockable">{t("Yes, usually")}</option>
                  <option value="damaged">{t("No, usually not")}</option>
                </select>
              </label>
            )}
            {!mapping.dead_weight_kg &&
              inspection.quantities.map((q) => (
                <label className="ask" key={q}>
                  <b>{t(q === "1" ? "Packed weight with 1 piece (kg)" : "Packed weight with {n} pieces (kg)", { n: q })}</b>
                  <span className="muted small">{t("The whole parcel, box included.")}</span>
                  <input type="number" inputMode="decimal" min="0" step="any" {...answer(`weight:${q}`)} />
                </label>
              ))}
          </div>
        </>
      )}

      {problem && (
        <div className="badge bad" role="alert" ref={problemBox}>
          <b>{tr(problem.message)}</b>
          {problem.details.length > 0 && <ul>{problem.details.map((d) => <li key={d}>{tr(d)}</li>)}</ul>}
          {problem.retry && <> <button className="link" onClick={problem.retry}>{t("Try again")}</button></>}
        </div>
      )}

      {first && second && mapping && inspection && (
        <div className="actions">
          <BusyButton className="primary" onClick={calculate} busy={busy === "calculate"} busyLabel={t("Calculating…")} disabled={!!busy || todo.length > 0}>
            {t("Looks right")}
          </BusyButton>
          {todo.length > 0 && <span className="muted small">{t("Still needed:")} {todo.join(", ")}</span>}
        </div>
      )}
    </section>
  );
}
