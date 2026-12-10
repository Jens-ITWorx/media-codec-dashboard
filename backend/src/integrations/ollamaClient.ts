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

export function createOllamaClient(options: {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
  now?: () => number;
}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  let cachedStatus: { at: number; value: ReturnType<typeof probeStatus> } | null = null;

  async function probeStatus() {
    try {
      const response = await fetchImpl(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(Math.min(options.timeoutMs, STATUS_TIMEOUT_MS)) });
      if (!response.ok) return { configured: true, reachable: false, model: options.model, modelAvailable: false, error: `HTTP ${response.status}` };
      const payload = await response.json() as { models?: Array<{ name?: string; model?: string }> };
      const names = (payload.models ?? []).flatMap((item) => [item.name, item.model]).filter((value): value is string => Boolean(value));
      return { configured: true, reachable: true, model: options.model, modelAvailable: names.includes(options.model), error: null };
    } catch (error) {
      return { configured: true, reachable: false, model: options.model, modelAvailable: false, error: error instanceof Error ? error.message : "Ollama niet bereikbaar" };
    }
  }

  async function chat<T>(input: {
    format: object;
    prompt: string;
    schema: z.ZodType<T>;
  }): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: options.model,
          stream: false,
          think: false,
          format: input.format,
          options: { temperature: 0 },
          messages: [
            {
              role: "system",
              content: "Je bent een voorzichtige media-encodinganalist. Gebruik uitsluitend het aangeleverde bewijs. Verzin geen metingen. VMAF/XPSNR is alleen post-encode bewijs. AV1 is nooit op zichzelf kwaliteitsbewijs. Antwoord in helder Nederlands en volg exact het JSON-schema.",
            },
            { role: "user", content: input.prompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Ollama antwoordde met status ${response.status}`);
      const payload = await response.json() as { message?: { content?: unknown } };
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
    model: options.model,
    status() {
      // Concurrent callers share one probe; the result is reused for a minute.
      const at = now();
      if (!cachedStatus || at - cachedStatus.at >= STATUS_TTL_MS) cachedStatus = { at, value: probeStatus() };
      return cachedStatus.value;
    },
    analyzeItem(prompt: string): Promise<OllamaItemAnalysis> {
      return chat({ format: ITEM_FORMAT, prompt, schema: itemAnalysisSchema });
    },
    analyzeCorpus(prompt: string): Promise<OllamaCorpusAnalysis> {
      return chat({ format: CORPUS_FORMAT, prompt, schema: corpusAnalysisSchema });
    },
  };
}

export type OllamaClient = ReturnType<typeof createOllamaClient>;
