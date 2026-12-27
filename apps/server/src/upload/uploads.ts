// Holds uploaded files while the seller confirms the columns, then one separate dataset per upload.
// Everything lives in memory: nothing is written to disk or to the ticket store.

import { randomBytes } from "node:crypto";
import { DataError } from "@marginloop/core";
import { Activity } from "../activity";
import type { Critic } from "../critic/critic";
import type { Drafter } from "../drafter/types";
import { Engine } from "../engine";
import { HttpError } from "../http-error";
import { MemoryStore } from "../store/memory";
import { Workflow } from "../workflow";
import { convert, inspect, type Confirmed, type Inspection, type NamedTab, type Told } from "./convert";
import type { Mapping } from "./fields";
import type { SheetMapper, Suggestion } from "./mapper";
import { readSheet, type Tab } from "./read-sheet";

export const MAX_DATASETS = 20;
const MAX_FILES = 12;
const FILE_TTL_MS = 30 * 60_000;

export interface TabRef {
  fileId: string;
  tab: string;
}

export interface Dataset {
  id: string; // "demo", "shop-…" for another sample shop, or a random ID nobody can guess
  engine: Engine;
  workflow: Workflow;
  told: Told[];
  notes: string[];
  files: string[];
  activity: Activity;
}

export class Uploads {
  private files = new Map<string, { name: string; tabs: Tab[]; at: number }>();
  private datasets = new Map<string, Dataset>();

  constructor(
    private readonly demo: Engine,
    private readonly drafter: Drafter,
    private readonly mapper: SheetMapper,
    private readonly now: () => Date = () => new Date(),
    private readonly critic?: Critic,
  ) {}

  async addFile(name: string, bytes: Buffer) {
    const tabs = await readSheet(name, bytes);
    const fileId = `file_${randomBytes(16).toString("hex")}`;
    this.dropOldFiles();
    this.files.set(fileId, { name: name.slice(0, 120), tabs, at: this.now().getTime() });
    return { fileId, name: name.slice(0, 120), tabs };
  }

  private dropOldFiles() {
    const oldest = this.now().getTime() - FILE_TTL_MS;
    for (const [id, f] of this.files) if (f.at < oldest || this.files.size >= MAX_FILES) this.files.delete(id);
  }

  private tab(ref: TabRef): NamedTab {
    const file = this.files.get(ref.fileId);
    if (!file) throw new HttpError(410, "That upload has expired. Choose your files again.");
    const tab = file.tabs.find((t) => t.name === ref.tab);
    if (!tab) throw new HttpError(400, `${file.name} has no tab called "${ref.tab}".`);
    return { fileName: file.name, tab };
  }

  suggest(ref: TabRef): Promise<Suggestion> {
    return this.mapper.suggest(this.tab(ref).tab);
  }

  inspect(refs: TabRef[], mapping: Mapping, sku: string | null): Inspection {
    return inspect(refs.map((r) => this.tab(r)), mapping, sku, this.demo.ds.boxes.map((b) => b.boxCode));
  }

  create(refs: [TabRef, TabRef], confirmed: Confirmed): Dataset {
    const tabs: [NamedTab, NamedTab] = [this.tab(refs[0]), this.tab(refs[1])];
    if (tabs[0].tab === tabs[1].tab) throw new HttpError(400, "Choose two different sheets, one for each month.");
    const id = `up_${randomBytes(16).toString("hex")}`;
    const converted = convert(tabs, confirmed, { sellerId: id, read: this.demo.read, ds: this.demo.ds, today: this.now().toISOString().slice(0, 10) });

    let engine: Engine;
    try {
      engine = new Engine(converted.read);
    } catch (err) {
      if (err instanceof DataError) throw converted.explain(err);
      const slab = /No shipping slab for zone=(\w+) at ([\d.]+) kg/.exec((err as Error).message);
      if (slab) {
        throw new HttpError(422, "These parcels are too heavy for the sample shipping rates.", [
          `At least one ${slab[1]} parcel is billed at ${slab[2]} kg. MarginLoop's sample rates stop at ${Math.max(...this.demo.ds.rates.map((r) => r.maxKg))} kg.`,
        ]);
      }
      throw err;
    }

    const store = new MemoryStore();
    const dataset: Dataset = {
      id,
      engine,
      // Its own store, so drafts and tickets can't mix with another upload's or reach the database.
      workflow: new Workflow(engine, store, this.drafter, this.now, this.critic),
      told: converted.told,
      notes: converted.notes,
      files: tabs.map((t) => t.fileName),
      activity: new Activity(store, this.now), // goes when the upload goes, like everything else about it
    };
    while (this.datasets.size >= MAX_DATASETS) this.datasets.delete(this.datasets.keys().next().value!);
    this.datasets.set(id, dataset);
    for (const r of refs) this.files.delete(r.fileId);
    return dataset;
  }

  get(id: string): Dataset | undefined {
    return this.datasets.get(id);
  }
}
