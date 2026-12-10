import { useCallback, useEffect, useRef, useState } from "react";

import {
  analyzeQualityCorpus,
  analyzeQualityItem,
  fetchQualityCorpus,
  fetchQualityIntelligence,
  fetchQualityReports,
  reviewQualityRecommendation,
  saveQualityFeedback,
} from "../lib/api";
import type { QualityCorpusReport, QualityIntelligenceReport, QualityReportsModule } from "../lib/types";

export function useQualityIntelligence(options: { enabled: boolean; itemKey: string | null }) {
  const [report, setReport] = useState<QualityIntelligenceReport | null>(null);
  const [corpus, setCorpus] = useState<QualityCorpusReport | null>(null);
  const [reports, setReports] = useState<QualityReportsModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [analyzingItem, setAnalyzingItem] = useState(false);
  const [analyzingCorpus, setAnalyzingCorpus] = useState(false);
  const [reportsLoading, setReportsLoading] = useState(false);
  const reportCacheRef = useRef(new Map<string, QualityIntelligenceReport>());
  const reportsControllerRef = useRef<AbortController | null>(null);
  const reportsPromiseRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (!options.enabled || !options.itemKey) { setReport(null); setLoading(false); return; }
    const controller = new AbortController();
    const cached = reportCacheRef.current.get(options.itemKey) ?? null;
    setReport(cached);
    setLoading(true);
    void fetchQualityIntelligence(options.itemKey, controller.signal)
      .then((payload) => {
        if (!controller.signal.aborted) {
          reportCacheRef.current.set(options.itemKey!, payload);
          setReport(payload);
          setError(null);
        }
      })
      .catch((caught) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "De kwaliteitsanalyse van deze titel kon niet worden geladen."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [options.enabled, options.itemKey]);

  useEffect(() => () => reportsControllerRef.current?.abort(), []);
  useEffect(() => {
    if (!options.enabled) {
      reportsControllerRef.current?.abort();
      reportsPromiseRef.current = null;
      setReportsLoading(false);
    }
  }, [options.enabled]);

  const loadReports = useCallback(async () => {
    if (!options.enabled) return;
    if (reportsPromiseRef.current) return reportsPromiseRef.current;
    const controller = new AbortController();
    reportsControllerRef.current = controller;
    setReportsLoading(true);
    const request = Promise.all([fetchQualityCorpus(controller.signal), fetchQualityReports(controller.signal)])
      .then(([corpusPayload, reportsPayload]) => {
        if (!controller.signal.aborted) {
          setCorpus(corpusPayload);
          setReports(reportsPayload);
          setError(null);
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Ollama-rapporten konden niet worden geladen");
      })
      .finally(() => {
        if (reportsControllerRef.current === controller) {
          reportsControllerRef.current = null;
          reportsPromiseRef.current = null;
          if (!controller.signal.aborted) setReportsLoading(false);
        }
      });
    reportsPromiseRef.current = request;
    return request;
  }, [options.enabled]);

  const analyzeItem = useCallback(async () => {
    if (!options.itemKey) return;
    setAnalyzingItem(true);
    try {
      const payload = await analyzeQualityItem(options.itemKey);
      reportCacheRef.current.set(options.itemKey, payload);
      setReport(payload);
      setError(null);
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : "De Ollama-analyse is mislukt."); }
    finally { setAnalyzingItem(false); }
  }, [options.itemKey]);

  const submitFeedback = useCallback(async (input: Parameters<typeof saveQualityFeedback>[1]) => {
    if (!options.itemKey) return;
    try {
      const payload = await saveQualityFeedback(options.itemKey, input);
      reportCacheRef.current.set(options.itemKey, payload);
      setReport(payload);
      const [corpusPayload, reportsPayload] = await Promise.all([fetchQualityCorpus(), fetchQualityReports()]);
      setCorpus(corpusPayload); setReports(reportsPayload); setError(null);
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Feedback failed"); }
  }, [options.itemKey]);

  const analyzeCorpus = useCallback(async () => {
    setAnalyzingCorpus(true);
    try { setCorpus(await analyzeQualityCorpus()); setReports(await fetchQualityReports()); setError(null); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Corpus analysis failed"); }
    finally { setAnalyzingCorpus(false); }
  }, []);

  const reviewRecommendation = useCallback(async (recommendationKey: string, input: { decision: "accepted" | "rejected" | "pending"; note?: string }) => {
    try {
      const payload = await reviewQualityRecommendation(recommendationKey, input);
      setReports(payload);
      setCorpus(await fetchQualityCorpus());
      setError(null);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Aanbeveling kon niet worden bijgewerkt"); }
  }, []);

  return { report, corpus, reports, error, loading, reportsLoading, analyzingItem, analyzingCorpus, analyzeItem, analyzeCorpus, loadReports, submitFeedback, reviewRecommendation };
}
