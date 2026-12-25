// Suggests which column is which. The seller confirms every suggestion, and code reads every value.

import { z } from "zod";
import { LlmError } from "../llm/errors";
import type { GeminiJson } from "../llm/gemini-json";
import {
  CONDITION_VALUES, emptyMapping, emptyValueMaps, FIELD_KEYS, FIELDS, STATUS_VALUES, ZONE_VALUES,
  type FieldKey, type Mapping, type ValueMaps,
} from "./fields";
import { guessMapping } from "./guess";
import type { Tab } from "./read-sheet";
import { samplesForGemini } from "./samples";

export interface Suggestion {
  mapping: Mapping;
  reasons: Partial<Record<FieldKey, string>>;
  values: ValueMaps;
  by: { kind: "gemini" | "names"; model?: string };
  /** Why Gemini didn't answer, or what it got wrong. Shown to the seller. */
  notice?: string;
}

export interface SheetMapper {
  suggest(tab: Tab): Promise<Suggestion>;
}

/** Works without AI: matches common column names. */
export class NameMapper implements SheetMapper {
  async suggest(tab: Tab): Promise<Suggestion> {
    return { mapping: guessMapping(tab.columns), reasons: {}, values: emptyValueMaps(), by: { kind: "names" } };
  }
}

const VALUE_CHOICES: Record<"zone" | "status" | "return_condition", readonly string[]> = {
  zone: ZONE_VALUES,
  status: STATUS_VALUES,
  return_condition: CONDITION_VALUES,
};

const Answer = z.object({
  columns: z.array(z.object({ field: z.enum(FIELD_KEYS), column: z.string().nullish(), reason: z.string().nullish() })),
  values: z.array(z.object({ field: z.string(), sheet_value: z.string(), meaning: z.string() })).nullish(),
});

export const MAPPING_JSON_SCHEMA = {
  type: "object",
  properties: {
    columns: {
      type: "array",
      items: {
        type: "object",
        properties: {
          field: { type: "string", enum: FIELD_KEYS },
          column: { type: "string", description: "The matching column name, copied exactly. Empty when there is none." },
          reason: { type: "string", description: "One short sentence for the seller." },
        },
        required: ["field", "column", "reason"],
      },
    },
    values: {
      type: "array",
      items: {
        type: "object",
        properties: {
          field: { type: "string", enum: Object.keys(VALUE_CHOICES) },
          sheet_value: { type: "string", description: "A sample value, copied exactly." },
          meaning: { type: "string", enum: [...ZONE_VALUES, ...STATUS_VALUES, ...CONDITION_VALUES] },
        },
        required: ["field", "sheet_value", "meaning"],
      },
    },
  },
  required: ["columns", "values"],
} as const;

export class GeminiMapper implements SheetMapper {
  private readonly names = new NameMapper();

  constructor(
    private readonly gemini: GeminiJson,
    private readonly system: string,
  ) {}

  async suggest(tab: Tab): Promise<Suggestion> {
    const prompt = `Match this sheet's columns to the fields.\n\`\`\`json\n${JSON.stringify(
      { fields: FIELDS.map(({ key, label, help }) => ({ key, label, help })), sheet_columns: samplesForGemini(tab) },
      null,
      1,
    )}\n\`\`\``;

    let answer;
    let model: string;
    try {
      const res = await this.gemini.ask({ system: this.system, prompt, schema: MAPPING_JSON_SCHEMA, temperature: 0 });
      answer = Answer.safeParse(res.raw);
      model = res.model;
    } catch (err) {
      if (!(err instanceof LlmError)) throw err;
      return { ...(await this.names.suggest(tab)), notice: `${err.message} The columns below were matched by name instead, so check them closely.` };
    }
    if (!answer.success) {
      return { ...(await this.names.suggest(tab)), notice: "Gemini's answer couldn't be used. The columns below were matched by name instead, so check them closely." };
    }

    const mapping = emptyMapping();
    const reasons: Suggestion["reasons"] = {};
    const used = new Set<string>();
    let refused = 0;
    for (const { field, column, reason } of answer.data.columns) {
      if (!column || mapping[field]) continue;
      if (!tab.columns.includes(column) || used.has(column)) {
        refused++; // a column that isn't in the sheet, or one it already used
        continue;
      }
      mapping[field] = column;
      used.add(column);
      if (reason) reasons[field] = reason.slice(0, 160);
    }

    const values = emptyValueMaps();
    for (const v of answer.data.values ?? []) {
      const field = v.field as keyof typeof VALUE_CHOICES;
      if (VALUE_CHOICES[field]?.includes(v.meaning)) values[field][v.sheet_value] = v.meaning;
    }
    return {
      mapping,
      reasons,
      values,
      by: { kind: "gemini", model },
      notice: refused ? `Gemini named ${refused} column${refused > 1 ? "s" : ""} that can't be right. Those were ignored, so please pick them yourself.` : undefined,
    };
  }
}
