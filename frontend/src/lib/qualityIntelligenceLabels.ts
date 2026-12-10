// Dutch labels for the raw values of the advisory quality reports. The value sets mirror the
// server schema (backend/src/integrations/ollamaClient.ts); a value this file does not know
// gets a neutral wording, never the raw token.

const CATEGORY_LABELS: Record<string, string> = {
  efficiency: "Efficiëntie",
  measurement: "Meting",
  "quality-target": "Kwaliteitsdoel",
  routing: "Routering",
  "source-policy": "Bronbeleid",
};

const CONFIDENCE_LABELS: Record<string, string> = {
  high: "Hoog vertrouwen",
  low: "Laag vertrouwen",
  medium: "Gemiddeld vertrouwen",
};

const known = (labels: Record<string, string>, value: string | null | undefined): string | undefined =>
  typeof value === "string" && Object.hasOwn(labels, value) ? labels[value] : undefined;

export const recommendationCategoryLabel = (category: string | null | undefined): string => known(CATEGORY_LABELS, category) ?? "Andere categorie";

export const confidenceLabel = (confidence: string | null | undefined): string => known(CONFIDENCE_LABELS, confidence) ?? "Vertrouwen onbekend";
