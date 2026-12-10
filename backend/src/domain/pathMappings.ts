export type PathMapping = {
  from: string;
  to: string;
};

export function normalizeMediaPath(value: string): string {
  const normalized = value.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (normalized === "/") return normalized;
  return normalized.replace(/\/$/, "");
}

function containsTraversalSegment(value: string): boolean {
  return normalizeMediaPath(value).split("/").some((segment) => segment === "." || segment === "..");
}

function pathMatchesPrefix(path: string, prefix: string): boolean {
  const normalizedPath = normalizeMediaPath(path).toLowerCase();
  const normalizedPrefix = normalizeMediaPath(prefix).toLowerCase();
  return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
}

export function mapMediaPath(path: string, mappings: PathMapping[]): string | null {
  if (containsTraversalSegment(path)) return null;
  const normalizedPath = normalizeMediaPath(path);
  const mapping = [...mappings]
    .filter((candidate) => !containsTraversalSegment(candidate.from) && !containsTraversalSegment(candidate.to))
    .sort((left, right) => normalizeMediaPath(right.from).length - normalizeMediaPath(left.from).length)
    .find((candidate) => pathMatchesPrefix(normalizedPath, candidate.from));

  if (!mapping) return null;
  const from = normalizeMediaPath(mapping.from);
  const to = normalizeMediaPath(mapping.to);
  const suffix = normalizedPath.slice(from.length);
  return normalizeMediaPath(`${to}${suffix}`);
}

export function pathIsInside(path: string, directory: string): boolean {
  if (containsTraversalSegment(path) || containsTraversalSegment(directory)) return false;
  return pathMatchesPrefix(path, directory);
}
