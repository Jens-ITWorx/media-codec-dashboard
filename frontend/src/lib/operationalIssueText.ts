/**
 * The line in words under a problem's title. A recorded tool log (FFmpeg output with its [codec @ 0x…] tags) or an
 * English server error is not a sentence for the reader: known causes get their plain meaning, any other log a short
 * pointer to the technical reason. A detail that only repeats the title is left out. The raw text always stays under
 * "Technische reden bekijken".
 */
const KNOWN_CAUSES: Array<[RegExp, string]> = [
  [/nvenc[\s\S]*(out of memory|cannot allocate memory)|(out of memory|cannot allocate memory)[\s\S]*nvenc/i,
    "De GPU-encoder had te weinig videogeheugen om te starten. Dat is meestal tijdelijk: een nieuwe poging zodra de GPU vrij is, lukt doorgaans wel."],
  [/cannot allocate memory|out of memory/i, "De encoder kreeg niet genoeg geheugen. Dat is meestal tijdelijk; probeer het opnieuw zodra er minder tegelijk loopt."],
  [/Quality retry not admitted/i, "Een nieuwe kwaliteitspoging werd niet toegelaten: voor deze versie van de bron loopt al een poging of is er al een eindbesluit."],
  [/Invalid data found when processing input|Error while decoding|corrupt/i, "De encoder kon de bron niet foutloos lezen; de bron is waarschijnlijk beschadigd."],
  [/No space left on device/i, "Het doel had geen vrije schijfruimte meer tijdens het schrijven."],
];

const TOOL_LOG = /\[[\w#:/.-]+ @ 0x[0-9a-f]+\]|\[(?:vost|vf|enc|in|out)#\d/i;

export function plainIssueDetail(title: string, detail: string | null | undefined): string | null {
  const text = detail?.trim();
  if (!text) return null;
  if (text === title.trim()) return null;
  const known = KNOWN_CAUSES.find(([pattern]) => pattern.test(text));
  // A step name before the log ("Adaptieve kwaliteitssteekproef: …") says where it happened.
  const step = /^([^:[\]]{3,60}):\s/.exec(text)?.[1];
  if (known) return step ? `${step}: ${known[1].charAt(0).toLowerCase()}${known[1].slice(1)}` : known[1];
  if (TOOL_LOG.test(text) || text.length > 280) return step ? `${step} mislukte; de foutmelding van de encoder staat bij de technische reden.` : "De foutmelding van de encoder staat bij de technische reden.";
  return text;
}
