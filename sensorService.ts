/**
 * sensorService.ts
 * ------------------
 * Collects the non-intrusive behavioral signals described in doc section 6:
 * activity/inactivity, movement, battery, and time context. Runs a
 * foreground sampler while the app is open, plus a background task so
 * samples continue (subject to OS background limits) when the app is
 * backgrounded.
 *
 * Privacy note (doc section 16): this deliberately collects only aggregate
 * signals — accelerometer magnitude, not raw audio/camera/location history.
 * Location is fetched only at prediction/alert time, not continuously.
 */
import { Accelerometer } from "expo-sensors";
import * as Battery from "expo-battery";
import * as TaskManager from "expo-task-manager";
import * as BackgroundFetch from "expo-background-fetch";
import { AppState, AppStateStatus } from "react-native";

export interface BehavioralSample {
  inactivityMinutes: number;
  movementLevel: number; // 0-1 normalized
  screenUnlocksLastHour: number;
  batteryLevel: number; // 0-100
  isCharging: boolean;
  hourOfDay: number;
}

const BACKGROUND_TASK_NAME = "guardianai-behavioral-sample";

let lastInteractionAt = Date.now();
let unlockCountThisHour = 0;
let unlockWindowStart = Date.now();
let movementSamples: number[] = [];
let accelSubscription: { remove: () => void } | null = null;

/** Call this from anywhere the user demonstrably interacted with the app
 * (a tap, a screen focus, answering a safety notification, etc). */
export function recordInteraction() {
  lastInteractionAt = Date.now();
}

/** Call this when the app transitions to foreground (a proxy for "unlock"
 * while GuardianAI is the active app; a native module would be needed to
 * observe true device-wide unlocks, which is out of scope for this scaffold). */
function recordForegroundEvent() {
  const now = Date.now();
  if (now - unlockWindowStart > 60 * 60 * 1000) {
    unlockWindowStart = now;
    unlockCountThisHour = 0;
  }
  unlockCountThisHour += 1;
  recordInteraction();
}

export function startForegroundMonitoring() {
  // Movement: sample accelerometer magnitude to build a rolling
  // "movement level" rather than storing raw waveform data.
  Accelerometer.setUpdateInterval(2000);
  accelSubscription = Accelerometer.addListener(({ x, y, z }) => {
    const magnitude = Math.sqrt(x * x + y * y + z * z);
    // Subtract gravity's ~1.0 baseline so stillness reads near 0.
    const delta = Math.abs(magnitude - 1.0);
    movementSamples.push(delta);
    if (movementSamples.length > 30) movementSamples.shift();
  });

  AppState.addEventListener("change", (state: AppStateStatus) => {
    if (state === "active") recordForegroundEvent();
  });
}

export function stopForegroundMonitoring() {
  accelSubscription?.remove();
  accelSubscription = null;
}

async function currentMovementLevel(): Promise<number> {
  if (movementSamples.length === 0) return 0;
  const avg = movementSamples.reduce((a, b) => a + b, 0) / movementSamples.length;
  // Normalize roughly into 0-1; tune the divisor against real device data.
  return Math.max(0, Math.min(1, avg / 0.5));
}

export async function collectBehavioralSample(): Promise<BehavioralSample> {
  const batteryLevel = Math.round((await Battery.getBatteryLevelAsync()) * 100);
  const batteryState = await Battery.getBatteryStateAsync();
  const isCharging = batteryState === Battery.BatteryState.CHARGING;
  const inactivityMinutes = (Date.now() - lastInteractionAt) / 60000;
  const movementLevel = await currentMovementLevel();
  const hourOfDay = new Date().getHours();

  return {
    inactivityMinutes,
    movementLevel,
    screenUnlocksLastHour: unlockCountThisHour,
    batteryLevel,
    isCharging,
    hourOfDay,
  };
}

// --- Background task ---------------------------------------------------
// Registers periodic sampling via expo-background-fetch so the risk engine
// (riskEngine.ts) still gets samples when the app isn't in the foreground.
// OS background execution limits (especially on Android with battery
// optimization enabled) mean this is best-effort, not guaranteed — see
// doc section 20 (Limitations).

TaskManager.defineTask(BACKGROUND_TASK_NAME, async () => {
  try {
    const sample = await collectBehavioralSample();
    const { onBackgroundSample } = await import("./riskEngine");
    await onBackgroundSample(sample);
    return BackgroundFetch.BackgroundFetchResult.NewData;
  } catch (err) {
    console.warn("GuardianAI background task failed", err);
    return BackgroundFetch.BackgroundFetchResult.Failed;
  }
});

export async function registerBackgroundSampling() {
  const status = await BackgroundFetch.getStatusAsync();
  if (status === BackgroundFetch.BackgroundFetchStatus.Restricted ||
      status === BackgroundFetch.BackgroundFetchStatus.Denied) {
    console.warn("Background execution is restricted; monitoring will only run in foreground.");
    return;
  }

  await BackgroundFetch.registerTaskAsync(BACKGROUND_TASK_NAME, {
    minimumInterval: 15 * 60, // 15 min: Android's practical floor for background fetch
    stopOnTerminate: false,
    startOnBoot: true,
  });
}
