import { useEffect, useState } from "react";
import { fetchTdarrWorkspace } from "../lib/api";
import type { TdarrWorkspace } from "../lib/types";
import { AutomationSettings } from "./AutomationSettings";
import { SourceAutopilotSettings } from "./SourceAutopilotSettings";
import { QualityRetries } from "./QualityRetries";
import { EncoderPasses } from "./EncoderPasses";

export function AutomationAdministration() {
  const [data,setData]=useState<TdarrWorkspace | null>(null);
  const [error,setError]=useState<string | null>(null);
  const [version,setVersion]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError(null);
    void fetchTdarrWorkspace(controller.signal).then(result=>{if(!controller.signal.aborted)setData(result);}).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error ? cause.message : "Automatisering niet beschikbaar");});
    return ()=>controller.abort();
  },[version]);
  if(error)return <p className="ins-error" role="alert">{error} <button className="ds-button" type="button" onClick={()=>setVersion(value=>value+1)}>Opnieuw laden</button></p>;
  if(!data)return <p role="status">Automatisering wordt geladen…</p>;
  return <div className="ins-automation">
    <p>Het platform kiest geschikte bestanden op besparingskans: H.264, bronklasse en omvang. Kwaliteit, vrije opslag en collectie- en capaciteitslimieten blijven voorwaarden voor toelating.</p>
    <p>Nieuwe toelating pauzeren onderbreekt geen lopende encode en stopt geen healthchecks. De afzonderlijke nodebediening staat bij <a href="/processing">Verwerking</a>.</p>
    {data.automation ? <AutomationSettings automation={data.automation} /> : <p>Automatisering is niet beschikbaar.</p>}
    <QualityRetries />
    <EncoderPasses />
    {data.sourceAutopilot ? <SourceAutopilotSettings autopilot={data.sourceAutopilot} /> : null}
  </div>;
}
