/**
 * Shares what report items have in common while a report is loaded.
 *
 * Every item carries its own decision, dispositions, AV1 health, evidence and
 * playback objects, full of labels and summaries from a small fixed set. On the
 * live report (36.5k items) identical copies were half of the store's memory:
 * 92 -> 50 MiB with them shared.
 *
 * Strings are interned, and nested plain objects and arrays with identical
 * content become one shared, frozen object. Frozen, because a write to a shared
 * object would change every item that holds it: in strict-mode code that write
 * now throws instead. Top-level item objects stay their own and stay writable.
 *
 * One compactor per load: its pools are dropped with it, so a report that is
 * replaced takes its shared objects along.
 */
export function createReportItemCompactor(): <T extends object>(item: T) => T {
  const strings = new Map<string, string>();
  const shared = new Map<string, object>();

  const intern = (value: string): string => {
    const known = strings.get(value);
    if (known !== undefined) return known;
    strings.set(value, value);
    return value;
  };

  // An exact key for a primitive: type and value, so 0 and -0, NaN and null,
  // undefined and a missing property never fall together.
  const primitiveKey = (value: unknown): string | null => {
    switch (typeof value) {
      case "string": return `s${JSON.stringify(value)}`;
      case "number": return Object.is(value, -0) ? "n-0" : `n${String(value)}`;
      case "boolean": return value ? "t" : "f";
      case "undefined": return "u";
      default: return value === null ? "z" : null;
    }
  };

  const isPlainObject = (value: object): boolean => {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };

  // Returns the shared copy and its key, or the value itself and null when it is
  // not a tree of plain objects, arrays and primitives (left exactly as it was).
  const share = (value: object): { value: object; key: string | null } => {
    const parts: string[] = [];
    let shareable = true;
    // An object met before (the same reference twice, or a shared constant) may already be
    // frozen: it is only keyed then, never written.
    const writable = !Object.isFrozen(value);
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const element: unknown = value[index];
        if (writable && typeof element === "string") value[index] = intern(element);
        if (element !== null && typeof element === "object") {
          const inner = share(element);
          if (writable) value[index] = inner.value;
          if (inner.key === null) shareable = false; else parts.push(inner.key);
        } else {
          const key = primitiveKey(element);
          if (key === null) shareable = false; else parts.push(key);
        }
      }
      if (!shareable) return { value, key: null };
      const key = `[${parts.join(",")}]`;
      return reuse(key, value);
    }
    if (!isPlainObject(value)) return { value, key: null };
    const record = value as Record<string, unknown>;
    for (const name of Object.keys(record)) {
      const field = record[name];
      if (writable && typeof field === "string") record[name] = intern(field);
      if (field !== null && typeof field === "object") {
        const inner = share(field);
        if (writable) record[name] = inner.value;
        if (inner.key === null) shareable = false; else parts.push(`${JSON.stringify(name)}:${inner.key}`);
      } else {
        const key = primitiveKey(field);
        if (key === null) shareable = false; else parts.push(`${JSON.stringify(name)}:${key}`);
      }
    }
    if (!shareable) return { value, key: null };
    return reuse(`{${parts.join(",")}}`, value);
  };

  const reuse = (key: string, value: object): { value: object; key: string } => {
    const known = shared.get(key);
    if (known) return { value: known, key };
    shared.set(key, Object.isFrozen(value) ? value : Object.freeze(value));
    return { value, key };
  };

  return <T extends object>(item: T): T => {
    const record = item as Record<string, unknown>;
    for (const name of Object.keys(record)) {
      const field = record[name];
      if (typeof field === "string") record[name] = intern(field);
      else if (field !== null && typeof field === "object") record[name] = share(field).value;
    }
    return item;
  };
}
