import { describe, expect, it } from "vitest";
import { createProcessingActivityMonitor } from "../services/processingActivityMonitor";
import type { TdarrConnection } from "../integrations/tdarrClient";

describe("observed processing activity", () => {
  it("requires continuous fresh zero-fps evidence and deduplicates the same worker", () => {
    let now = Date.parse("2026-10-15T10:00:00Z");
    const monitor = createProcessingActivityMonitor(()=>now);
    const nodes = [{id:"node", name:"GPU",paused:false,active:[{id:"worker",type:"transcode",file:"/Films/example.mkv",startedAt:new Date(now).toISOString(),sourceSizeBytes:1000,stage:"Execute",progress:10,outputSizeBytes:100,fps:0}]}] as NonNullable<TdarrConnection["nodes"]>;
    const observe=()=>monitor.observe({sampledAt:new Date(now).toISOString(),available:true,nodes});
    expect(observe()).toEqual([]);
    let warnings=observe();
    for(let minute=1;minute<=30;minute++){now+=60_000;warnings=observe();}
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("Dit bewijst geen vastgelopen taak");
    now+=60_000;expect(observe()[0].id).toBe(warnings[0].id);
    nodes[0]!.active![0]!.fps=24;now+=60_000;expect(observe()).toEqual([]);
    nodes[0]!.active![0]!.fps=0;now+=60_000;expect(observe()).toEqual([]);
    now+=180_000;expect(observe()).toEqual([]);
  });

  it("excludes healthchecks, absent telemetry, stale runtime and source changes", () => {
    let now=Date.parse("2026-10-15T10:00:00Z");
    const monitor=createProcessingActivityMonitor(()=>now);
    const nodes=[{id:"n",name:"GPU",paused:false,active:[{id:"w",type:"healthcheck",file:"/Films/a",startedAt:new Date(now).toISOString(),sourceSizeBytes:100,stage:"Probe",progress:0,outputSizeBytes:0,fps:0}]}] as NonNullable<TdarrConnection["nodes"]>;
    for(let minute=0;minute<40;minute++){now+=60_000;expect(monitor.observe({sampledAt:new Date(now).toISOString(),available:true,nodes})).toEqual([]);}
    nodes[0]!.active![0]!.type="transcode";
    nodes[0]!.active![0]!.fps=null;
    for(let minute=0;minute<40;minute++){now+=60_000;expect(monitor.observe({sampledAt:new Date(now).toISOString(),available:true,nodes})).toEqual([]);}
    nodes[0]!.active![0]!.fps=0;
    expect(monitor.observe({sampledAt:new Date(now-300_000).toISOString(),available:true,nodes})).toEqual([]);
    expect(monitor.observe({sampledAt:new Date(now).toISOString(),available:false,nodes})).toEqual([]);
    nodes[0]!.active![0]!.file="/Films/new";
    now+=60_000;expect(monitor.observe({sampledAt:new Date(now).toISOString(),available:true,nodes})).toEqual([]);
  });
});
