// Switches between the sample shops, each with a different problem, or to the seller's own sheets.

import { useEffect, useState } from "react";
import { api, currentDataset, messageOf } from "../api";
import { inr } from "../format";
import { t, tr } from "../i18n";
import { FIRST_SHOP, SAMPLES } from "../shops";
import type { SampleShop } from "../types";
import { Sheet } from "./Help";
import { RowBones } from "./loading";
import { Icon } from "./ui";

export function ShopPicker({ onPick, onUpload, onClose }: { onPick: (id: string | null) => void; onUpload: () => void; onClose: () => void }) {
  const [shops, setShops] = useState<SampleShop[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let here = true;
    setError(null);
    api.get<{ shops: SampleShop[] }>("/api/shops").then((x) => here && setShops(x.shops), (e) => here && setError(messageOf(e)));
    return () => void (here = false);
  }, [tries]);
  const open = currentDataset.get() ?? FIRST_SHOP;

  return (
    <Sheet title={t("Choose a shop")} onClose={onClose} className="shops">
      <p>{t("Each sample shop has a different problem. Your place in each one is kept.")}</p>
      {!shops && !error && <RowBones rows={5} />}
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={() => setTries(tries + 1)}>{t("Try again")}</button></p>}
      {shops && (
        <ul>
          {shops.map((shop) => {
            const about = SAMPLES[shop.id];
            return (
              <li key={shop.id}>
                <button aria-current={shop.id === open || undefined} onClick={() => (shop.id === open ? onClose() : onPick(shop.id === FIRST_SHOP ? null : shop.id))}>
                  <span className="log-mark"><Icon name={about?.icon ?? "bag"} /></span>
                  <span>
                    <b>{about ? t(about.problem) : tr(shop.name)}</b>
                    <span className="shop-name">{tr(shop.name)} · {tr(shop.product)}</span>
                    {about && <small>{t(about.see)}</small>}
                  </span>
                  <span className={`shop-change ${shop.change < 0 ? "neg" : "pos"}`}>{shop.change < 0 ? "▼" : "▲"} {inr(Math.abs(shop.change))}<small>{shop.id === open ? t("Open now") : t("per order")}</small></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="sheet-buttons"><button onClick={onUpload}>{t("Use my own sheets")}</button></div>
    </Sheet>
  );
}
