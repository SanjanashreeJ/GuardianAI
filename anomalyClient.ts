/**
 * anomalyClient.ts
 * -----------------
 * Talks to the Python backend (backend/app.py). Set EXPO_PUBLIC_API_BASE_URL
 * to your deployed Render/Koyeb URL, e.g. https://guardianai-ml.onrender.com
 */
import type { BehavioralSample } from "./sensorService";

const API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL || "http://localhost:8000";

export interface AnomalyResult {
  anomalyScore: number;
  isAnomalous: boolean;
  baselineReady: boolean;
}

function toApiPayload(userId: string, sample: BehavioralSample) {
  return {
    user_id: userId,
    inactivity_minutes: sample.inactivityMinutes,
    movement_level: sample.movementLevel,
    screen_unlocks_last_hour: sample.screenUnlocksLastHour,
    battery_level: sample.batteryLevel,
    is_charging: sample.isCharging,
    hour_of_day: sample.hourOfDay,
    notification_response_delay_min: null,
  };
}

export async function trainBaseline(userId: string, samples: BehavioralSample[]): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/baseline/train`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      user_id: userId,
      samples: samples.map((s) => toApiPayload(userId, s)),
    }),
  });
  if (!res.ok) throw new Error(`Baseline training failed: ${res.status}`);
}

export async function predictAnomaly(
  userId: string,
  sample: BehavioralSample
): Promise<AnomalyResult> {
  const res = await fetch(`${API_BASE_URL}/predict`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(toApiPayload(userId, sample)),
  });
  if (!res.ok) throw new Error(`Prediction failed: ${res.status}`);

  const data = await res.json();
  return {
    anomalyScore: data.anomaly_score,
    isAnomalous: data.is_anomalous,
    baselineReady: data.baseline_ready,
  };
}
