export type RetryMeasurement = {
  metric: "vmaf" | "xpsnr";
  score: number;
  cq: number;
  outputPercent: number;
  attempt: number;
  validationPassed: boolean;
  stagnantAttempts?: number;
};

export function decideQualityRetry(input: RetryMeasurement, maxAttempts = 6): {
  status: "pending" | "finished" | "review" | "retained";
  nextCq: number | null;
  reason: string;
} {
  const stop = (status: "finished" | "review" | "retained", reason: string) => ({ status, nextCq: null, reason });
  const threshold = input.metric === "vmaf" ? 95 : 41;
  if (![input.score, input.cq, input.outputPercent].every(Number.isFinite)
    || input.cq < 18 || input.cq > 42 || input.outputPercent <= 0
    || !Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 6
    || !Number.isInteger(maxAttempts) || maxAttempts < 2 || maxAttempts > 6 || !input.validationPassed) {
    return stop("review", "Technische validatie of meetgegevens ongeldig; origineel behouden.");
  }
  if (input.outputPercent >= 100) return stop("retained", "Geen ruimtebesparing meer; origineel bewust behouden.");
  const gap = threshold - input.score;
  if (gap <= 0) return stop("finished", "Kwaliteitsdoel bereikt; vervanging wacht op de definitieve bevestiging.");
  if (gap > (input.metric === "vmaf" ? 10 : 4)) return stop("review", "Uitzonderlijk grote scoreafwijking; controleer bron en meting voordat opnieuw wordt gecodeerd.");
  if ((input.stagnantAttempts ?? 0) >= 2) {
    return stop("review", "Twee opeenvolgende lagere CQ-waarden gaven geen kwaliteitsverbetering; controle nodig.");
  }
  if (input.attempt >= maxAttempts || input.cq <= 18) return stop("retained", "Kwaliteitsdoel binnen de toegestane pogingen en CQ-grens niet haalbaar; origineel behouden.");
  const step = gap <= (input.metric === "vmaf" ? 1 : 0.5) ? 1 : 2;
  const nextCq = Math.max(18, input.cq - step);
  return { status: "pending", nextCq, reason: `Nieuwe poging vanaf het origineel: CQ ${input.cq} → ${nextCq}; ${input.metric.toUpperCase()} ${input.score.toFixed(3)} / ${threshold}.` };
}
