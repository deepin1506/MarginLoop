import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../http-error";
import { ConfirmSchema, MappingSchema } from "./convert";
import { FIELDS } from "./fields";
import { MAX_FILE_BYTES, type Tab } from "./read-sheet";
import { previewSamples } from "./samples";
import type { Dataset, Uploads } from "./uploads";

const Ref = z.object({ fileId: z.string(), tab: z.string() });
const SuggestBody = z.object({ sheet: Ref });
const InspectBody = z.object({ sheets: z.array(Ref).min(1).max(2), mapping: MappingSchema, sku: z.string().nullable() });
const CreateBody = z.object({ sheets: z.tuple([Ref, Ref]) }).extend(ConfirmSchema.shape);

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  throw new HttpError(400, "Some answers are missing or not valid.", r.error.issues.map((i) => `${i.path.join(" → ") || "request"}: ${i.message}`));
}

const describeTab = (t: Tab) => ({ name: t.name, headerRow: t.headerRow, rowCount: t.rows.length, columns: previewSamples(t) });

export function registerUploads(app: FastifyInstance, uploads: Uploads, boxes: { boxCode: string; description: string; lengthCm: number; widthCm: number; heightCm: number }[], onSuggest?: (byGemini: boolean) => void, onCreate?: (d: Dataset) => void): void {
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));

  app.get("/api/uploads/options", async () => ({
    fields: FIELDS,
    boxes: boxes.map((b) => ({ boxCode: b.boxCode, description: b.description, size: `${b.lengthCm}×${b.widthCm}×${b.heightCm} cm` })),
  }));

  // One file, sent as raw bytes. The name travels in a header because it only decides .xlsx or .csv.
  app.post("/api/uploads/files", { bodyLimit: MAX_FILE_BYTES }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, "Send the file as application/octet-stream.");
    let name = "";
    try {
      name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
    } catch {
      // Falls through to the "Upload an .xlsx or .csv" message.
    }
    const f = await uploads.addFile(name, req.body);
    return reply.status(201).send({ fileId: f.fileId, name: f.name, tabs: f.tabs.map(describeTab) });
  });

  app.post("/api/uploads/suggest", async (req) => {
    const s = await uploads.suggest(parse(SuggestBody, req.body).sheet);
    onSuggest?.(s.by.kind === "gemini");
    return s;
  });

  app.post("/api/uploads/inspect", async (req) => {
    const b = parse(InspectBody, req.body);
    return uploads.inspect(b.sheets, b.mapping, b.sku);
  });

  // The seller pressed "Looks right". Only now is anything calculated.
  app.post("/api/uploads", async (req, reply) => {
    const { sheets, ...confirmed } = parse(CreateBody, req.body);
    const d = uploads.create(sheets, confirmed);
    onCreate?.(d);
    return reply.status(201).send({ datasetId: d.id });
  });
}
