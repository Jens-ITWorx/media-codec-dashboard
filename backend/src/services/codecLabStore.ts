import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { link, lstat, mkdir, open, readdir, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";

const MAX_EXPERIMENT_BYTES = 64 * 1024;
const RECORD_OVERHEAD_BYTES = 256;
const PAGE_SIZE = 25;
const filenamePattern = /^exp-([a-z0-9][a-z0-9._-]{7,127})\.json$/;

type Experiment = {
  experimentId: string;
  createdAt: string;
  sample: { sourceUri?: string | null };
  encoder: { arguments: string[] };
};

type RecordOnDisk = { payloadSha256: string; experiment: Experiment };
type ImportResult = { created: boolean; experimentId: string; payloadSha256: string };

let validatesContract: ValidateFunction<Experiment> | undefined;

function schemaValidator() {
  if (!validatesContract) {
    const schemaPath = join(__dirname, "../../../docs/schemas/codec-lab-experiment.schema.json");
    const contract = JSON.parse(readFileSync(schemaPath, "utf8")) as object;
    const ajv = new Ajv2020();
    addFormats(ajv, ["date-time", "uri"]);
    validatesContract = ajv.compile<Experiment>(contract);
  }
  return validatesContract;
}

export class CodecLabImportError extends Error {
  constructor(readonly status: 400 | 409 | 413, message: string) {
    super(message);
  }
}

function isPublicSource(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, "").toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      && host.includes(".") && !isIP(host) && !/\.(?:local|localhost|internal|lan|home|onion)$/.test(host);
  } catch {
    return false;
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => JSON.stringify(key) + ":" + canonicalJson(entry)).join(",") + "}";
  }
  return JSON.stringify(value);
}

function digest(payload: string): string {
  return createHash("sha256").update(payload).digest("hex");
}

function validateExperiment(input: unknown): { experiment: Experiment; payloadSha256: string } {
  const validate = schemaValidator();
  if (!validate(input)) throw new CodecLabImportError(400, "Ongeldig Codec Lab-experiment.");
  const source = input.sample.sourceUri;
  if ((source && !isPublicSource(source))
    || input.encoder.arguments.some(value => /(?:^|[=@\s'"])(?:[a-z][\w+.-]*:)?[\\/]+(?=\S)/i.test(value))) {
    throw new CodecLabImportError(400, "Gebruik openbare bronverwijzingen en relatieve encoderargumenten.");
  }
  const serialized = canonicalJson(input);
  if (Buffer.byteLength(serialized) > MAX_EXPERIMENT_BYTES) {
    throw new CodecLabImportError(413, "Codec Lab-experiment is groter dan 64 KiB.");
  }
  return { experiment: input, payloadSha256: digest(serialized) };
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

async function readRecord(path: string, expectedId: string): Promise<RecordOnDisk> {
  if (!(await lstat(path)).isFile()) throw new Error("Invalid Codec Lab storage entry");
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(MAX_EXPERIMENT_BYTES + RECORD_OVERHEAD_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const result = await file.read(buffer, bytesRead, buffer.length - bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead === buffer.length) throw new Error("Oversized Codec Lab storage entry");
    const raw = JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")) as Partial<RecordOnDisk> | null;
    const result = validateExperiment(raw?.experiment);
    if (result.experiment.experimentId !== expectedId || raw?.payloadSha256 !== result.payloadSha256) {
      throw new Error("Invalid Codec Lab storage identity");
    }
    return result;
  } finally {
    await file.close();
  }
}

export function createCodecLabStore(directory: string) {
  return {
    async importExperiment(input: unknown): Promise<ImportResult> {
      const record = validateExperiment(input);
      const { experimentId } = record.experiment;
      const destination = join(directory, "exp-" + experimentId + ".json");
      await mkdir(directory, { recursive: true, mode: 0o700 });

      const temporary = join(directory, "." + randomUUID() + ".tmp");
      try {
        await writeFile(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
        try {
          await link(temporary, destination);
          return { created: true, experimentId, payloadSha256: record.payloadSha256 };
        } catch (error) {
          if (!hasCode(error, "EEXIST")) throw error;
          const existing = await readRecord(destination, experimentId);
          if (existing.payloadSha256 !== record.payloadSha256) {
            throw new CodecLabImportError(409, "Dit experiment-ID hoort al bij andere meetgegevens.");
          }
          return { created: false, experimentId, payloadSha256: record.payloadSha256 };
        }
      } finally {
        await unlink(temporary).catch((error: unknown) => {
          if (!hasCode(error, "ENOENT")) throw error;
        });
      }
    },

    async listExperiments(offset = 0): Promise<{ experiments: Experiment[]; nextOffset?: number }> {
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (hasCode(error, "ENOENT")) return { experiments: [] };
        throw error;
      }

      // Stable ID ordering gives deterministic pages without reading all the experiment bodies.
      const names = entries.filter(entry => entry.isFile() && filenamePattern.test(entry.name))
        .map(entry => entry.name).sort();
      const page = names.slice(offset, offset + PAGE_SIZE + 1);
      const records = await Promise.all(page.slice(0, PAGE_SIZE).map(name =>
        readRecord(join(directory, name), filenamePattern.exec(name)![1]!)));
      return {
        experiments: records.map(record => record.experiment),
        ...(page.length > PAGE_SIZE ? { nextOffset: offset + PAGE_SIZE } : {}),
      };
    },
  };
}

export type CodecLabStore = ReturnType<typeof createCodecLabStore>;
