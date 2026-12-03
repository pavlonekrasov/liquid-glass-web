"use client";

import { useEffect, useState } from "react";
import {
  getGlassTelemetry,
  type GlassTelemetryReport,
} from "../core/telemetry.ts";

/**
 * Subscribes to live rendering telemetry across all Liquid Glass tiers.
 * Enables telemetry collection only while at least one subscriber is mounted.
 */
export function useGlassTelemetry(enabled = true): GlassTelemetryReport | null {
  const [report, setReport] = useState<GlassTelemetryReport | null>(null);

  useEffect(() => {
    if (!enabled) {
      setReport(null);
      return;
    }
    const telemetry = getGlassTelemetry();
    const prevEnabled = telemetry.enabled;
    telemetry.setEnabled(true);
    const unsubscribe = telemetry.subscribe(setReport);
    return () => {
      unsubscribe();
      if (!prevEnabled) telemetry.setEnabled(false);
    };
  }, [enabled]);

  return report;
}
