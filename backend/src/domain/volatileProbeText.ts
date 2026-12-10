/**
 * ffmpeg prefixes log lines with the address of its codec/demuxer context,
 * e.g. "[matroska,webm @ 0x55beb916f8c0]". That address changes on every run,
 * so an otherwise identical probe error would look like new report content
 * every scan. Replacing it with a fixed token keeps the content identity and
 * the stored text stable without losing the message itself.
 */
const CONTEXT_POINTER = /@\s*0x[0-9a-f]+/gi;
// Bare 64-bit user-space pointers (12-16 hex digits). Shorter hex values such
// as 8-digit codec tags (0x31637661) are stable and stay untouched.
const BARE_POINTER = /\b0x[0-9a-f]{12,16}\b/gi;

export const VOLATILE_POINTER_TOKEN = "0x…";

export function normalizeVolatileProbeText(text: string): string {
  if (!/0x/i.test(text)) return text;
  return text
    .replace(CONTEXT_POINTER, `@ ${VOLATILE_POINTER_TOKEN}`)
    .replace(BARE_POINTER, VOLATILE_POINTER_TOKEN);
}
