import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

export function resolveFrontendDistPath(options: {
  configuredPath?: string | null;
  currentWorkingDirectory?: string;
  moduleDirectory?: string;
} = {}): string | null {
  const currentWorkingDirectory = options.currentWorkingDirectory ?? process.cwd();
  const moduleDirectory = options.moduleDirectory ?? __dirname;
  const candidateDirectories = [
    options.configuredPath,
    join(currentWorkingDirectory, "frontend", "dist"),
    join(moduleDirectory, "..", "..", "frontend", "dist"),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);

  for (const candidateDirectory of candidateDirectories) {
    const absoluteDirectory = resolve(candidateDirectory);

    if (existsSync(join(absoluteDirectory, "index.html"))) {
      return absoluteDirectory;
    }
  }

  return null;
}
