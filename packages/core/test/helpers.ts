import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadDataset } from "../src";

export const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
export const readFixture = (f: string) => readFileSync(join(FIXTURES, f), "utf8");
export const loadDemo = (includeTrial = true) => loadDataset(readFixture, { includeTrial });
