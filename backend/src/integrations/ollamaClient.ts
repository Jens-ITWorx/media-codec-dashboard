import { readFileSync } from "node:fs";
import { z } from "zod";

export const itemAnalysisSchema = z.object({
  verdict: z.enum(["transcode", "keep", "reacquire-first", "inspect", "insufficient-evidence"]),
  worthTranscoding: z.boolean(),
  confidence: z.enum(["low", "medium", "high"]),
  summary: z.string().trim().min(1).max(1200),
  rationale: z.string().trim().min(1).max(3000),
  evidence: z.array(z.string().trim().min(1).max(500)).min(1).max(8),
  risks: z.array(z.string().trim().min(1).max(500)).max(8),
  expectedSavingsLow: z.number().int().min(0).max(100),
  expectedSavingsHigh: z.number().int().min(0).max(100),
  settingsNotes: z.string().trim().min(1).max(2000),
}).superRefine((value, context) => {
  if (value.expectedSavingsHigh < value.expectedSavingsLow) {
    context.addIssue({ code: "custom", message: "Expected savings range is inverted" });
  }
});

export const corpusAnalysisSchema = z.object({
  summary: z.string().trim().min(1).max(3000),
  suggestions: z.array(z.object({
    category: z.enum(["quality-target", "routing", "source-policy", "efficiency", "measurement"]),
    title: z.string().trim().min(1).max(180),
    rationale: z.string().trim().min(1).max(1200),
    evidence: z.string().trim().min(1).max(1200),
    confidence: z.enum(["low", "medium", "high"]),
    proposedChange: z.string().trim().min(1).max(1200),
    minimumSampleSize: z.number().int().min(1).max(100000),
  })).max(6),
});

export type OllamaItemAnalysis = z.infer<typeof itemAnalysisSchema>;
export type OllamaCorpusAnalysis = z.infer<typeof corpusAnalysisSchema>;

type FetchLike = typeof fetch;

const ITEM_FORMAT = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["transcode", "keep", "reacquire-first", "inspect", "insufficient-evidence"] },
    worthTranscoding: { type: "boolean" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    summary: { type: "string" },
    rationale: { type: "string" },
    evidence: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    expectedSavingsLow: { type: "integer", minimum: 0, maximum: 100 },
    expectedSavingsHigh: { type: "integer", minimum: 0, maximum: 100 },
    settingsNotes: { type: "string" },
  },
  required: ["verdict", "worthTranscoding", "confidence", "summary", "rationale", "evidence", "risks", "expectedSavingsLow", "expectedSavingsHigh", "settingsNotes"],
  additionalProperties: false,
} as const;

const CORPUS_FORMAT = {
  type: "object",
  properties: {
    summary: { type: "string" },
    suggestions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          category: { type: "string", enum: ["quality-target", "routing", "source-policy", "efficiency", "measurement"] },
          title: { type: "string" },
          rationale: { type: "string" },
          evidence: { type: "string" },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
          proposedChange: { type: "string" },
          minimumSampleSize: { type: "integer", minimum: 1 },
        },
        required: ["category", "title", "rationale", "evidence", "confidence", "proposedChange", "minimumSampleSize"],
        additionalProperties: false,
      },
    },
  },
  required: ["summary", "suggestions"],
  additionalProperties: false,
} as const;

// A reachable Ollama answers /api/tags in milliseconds. An unreachable host hangs
// until the timeout, and every quality dossier waited for it (10 s), so the
// result is shared for a minute.
const STATUS_TIMEOUT_MS = 2_000;
const STATUS_TTL_MS = 60_000;

// Free text, private evidence and prompts always require local execution.
const capability = "local.text@1";
function gateway() {
  let url = process.env.ITWORX_AI_URL;
  let token = process.env.ITWORX_AI_TOKEN;
  const path = "/run/secrets/itworx-ai.token";
  if (process.env.ITWORX_AI_TOKEN_FILE && process.env.ITWORX_AI_TOKEN_FILE !== path) throw new Error("Invalid gateway secret path");
  try {
    token = readFileSync(path, "utf8").trim();
    url ??= "http://itworx-ai-gateway:8080";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || process.env.ITWORX_AI_TOKEN_FILE) throw error;
  }
  if (url === undefined && token === undefined) return null;
  if (url !== "http://itworx-ai-gateway:8080" || !token?.trim()) throw new Error("Invalid private gateway configuration");
  return { url, headers: { authorization: "Bearer " + token, "content-type": "application/json" } };
}

type Cohort = { codec: string; samples: number; passRatePercent: number; averageSavingPercent: number | null };

// Project only aggregate numbers and canonical labels. Never forward the source object.
export function publicCohorts(groups: Cohort[]) {
  return groups.filter(g =>
    Number.isInteger(g.samples) && g.samples >= 5 && g.samples <= 100000 &&
    Number.isFinite(g.passRatePercent) && g.passRatePercent >= 0 && g.passRatePercent <= 100 &&
    (g.averageSavingPercent === null || (Number.isFinite(g.averageSavingPercent) && Math.abs(g.averageSavingPercent) <= 100))
  ).slice(0, 24).map(g => ({
    codec: ["h264", "hevc", "av1"].includes(g.codec) ? g.codec : "other",
    samples: g.samples,
    passRatePercent: Math.round(g.passRatePercent),
    averageSavingPercent: g.averageSavingPercent === null ? null : Math.round(g.averageSavingPercent),
  }));
}

export function createOllamaClient(options: {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
  now?: () => number;
}) {
  const target = gateway();
  const model = target ? capability : options.model;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  let cachedStatus: { at: number; value: ReturnType<typeof probeStatus> } | null = null;

  async function probeStatus() {
    try {
      const response = await fetchImpl(target ? target.url + "/v1/models" : baseUrl + "/api/tags", { ...(target ? { headers: target.headers, redirect: "error" } : {}), signal: AbortSignal.timeout(Math.min(options.timeoutMs, STATUS_TIMEOUT_MS)) });
      if (!response.ok) return { configured: true, reachable: false, model, modelAvailable: false, error: `HTTP ${response.status}` };
      const payload = await response.json() as { data?: { id: string }[]; models?: Array<{ name?: string; model?: string }> };
      const names = target ? payload.data?.map(m => m.id) ?? [] : (payload.models ?? []).flatMap((item) => [item.name, item.model]).filter((value): value is string => Boolean(value));
      return { configured: true, reachable: true, model, modelAvailable: names.includes(model), error: null };
    } catch (error) {
      return { configured: true, reachable: false, model, modelAvailable: false, error: error instanceof Error ? error.message : "Ollama niet bereikbaar" };
    }
  }

  function encode(input: { format: object; prompt: string; groups?: Cohort[] }) {
      const cohorts = target && input.groups ? publicCohorts(input.groups) : [];
      const messages = cohorts.length ? [
        { role: "system", content: "Analyseer codecgroepen in het Nederlands. Geef maximaal zes voorzichtige voorstellen volgens het JSON-schema. Bewaak VMAF en streamvalidatie." },
        { role: "user", content: JSON.stringify({ cohorts }) },
      ] : [
            {
              role: "system",
              content: "Je bent een voorzichtige media-encodinganalist. Gebruik uitsluitend het aangeleverde bewijs. Verzin geen metingen. VMAF/XPSNR is alleen post-encode bewijs. AV1 is nooit op zichzelf kwaliteitsbewijs. Antwoord in helder Nederlands en volg exact het JSON-schema.",
            },
            { role: "user", content: input.prompt },
          ];
      return JSON.stringify(target ? {
          model: cohorts.length ? "public.text@1" : model, messages, temperature: 0, max_tokens: 2048,
          response_format: { type: "json_schema", json_schema: { name: "analysis", schema: input.format } },
        } : { model, stream: false, think: false, format: input.format, options: { temperature: 0 }, messages });
  }

  const delivery = target ? {
    timeoutMs: options.timeoutMs,
    item: (prompt: string) => encode({ prompt, format: ITEM_FORMAT }),
    corpus: (prompt: string, groups: Cohort[]) => encode({ prompt, groups, format: CORPUS_FORMAT }),
    async request(path: string, method: "POST" | "GET", id?: string, body?: string) {
      return fetchImpl(target.url + path, {
        method, redirect: "error", body, signal: AbortSignal.timeout(Math.min(options.timeoutMs, 8000)),
        headers: { ...target.headers, ...(id ? { "Idempotency-Key": id, Prefer: "respond-async" } : {}) },
      });
    },
  } : null;

  async function chat<T>(input: {
    format: object;
    prompt: string;
    groups?: Cohort[];
    schema: z.ZodType<T>;
  }): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await fetchImpl(target ? target.url + "/v1/chat/completions" : baseUrl + "/api/chat", {
        method: "POST",
        headers: target?.headers ?? { "content-type": "application/json" },
        redirect: "error",
        body: encode(input),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Ollama antwoordde met status ${response.status}`);
      const result = await response.json();
      const payload = (target ? result.choices[0] : result) as { message?: { content?: unknown } };
      if (typeof payload.message?.content !== "string") throw new Error("Ollama gaf geen leesbaar antwoord");
      return input.schema.parse(JSON.parse(payload.message.content));
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Ollama-analyse duurde te lang", { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    delivery,
    model,
    status() {
      // Concurrent callers share one probe; the result is reused for a minute.
      const at = now();
      if (!cachedStatus || at - cachedStatus.at >= STATUS_TTL_MS) cachedStatus = { at, value: probeStatus() };
      return cachedStatus.value;
    },
    analyzeItem(prompt: string): Promise<OllamaItemAnalysis> {
      return chat({ format: ITEM_FORMAT, prompt, schema: itemAnalysisSchema });
    },
    corpusModel(groups: Cohort[]) {
      return target && publicCohorts(groups).length ? "public.text@1" : model;
    },
    analyzeCorpus(prompt: string, groups?: Cohort[]): Promise<OllamaCorpusAnalysis> {
      return chat({ format: CORPUS_FORMAT, prompt, groups, schema: corpusAnalysisSchema });
    },
  };
}

export type OllamaClient = ReturnType<typeof createOllamaClient>;
