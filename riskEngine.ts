/**
 * riskEngine.ts  (REPLACES mobile/src/services/riskEngine.ts)
 * -------------------------------------------------------------
 * Contextual risk assessment, safety confirmation, low-battery mechanism,
 * demo-mode scenarios, and emergency escalation that actually notifies the
 * trusted contacts.
 *
 * What changed vs. the previous version:
 *  1. triggerEmergency() now notifies every contact (via notifyContact.ts)
 *     and only tells the user "contacts notified" if a send succeeded.
 *  2. The no-response escalation has a real timer. Before, it only fired if a
 *     background sample happened to arrive, which Android may not schedule.
 *  3. In Demo Mode a new scenario replaces a pending safety check instead of
 *     being silently ignored.
 *  4. Normal Mode collects samples while the baseline is still learning and
 *     trains the backend once enough have been gathered. Before, nothing ever
 *     trained it, so behavioral alerts could never activate.
 *  5. Duplicate emergencies are suppressed for a few minutes in Normal Mode.
 *  6. Safe responses are saved to the alert history (shows false alerts avoided).
 *  7. A critical-battery emergency no longer also runs the behavioral check.
 *
 * Demo Mode is deterministic: scenarios are decided by fixed rules and use
 * preset scores. It exercises the SAME alert workflow, but it does not call
 * the Isolation Forest. Normal Mode uses the real model.
 */
import * as Notifications from "expo-notifications";
import type { BehavioralSample } from "./sensorService";
import { predictAnomaly, trainBaseline } from "./anomalyClient";
import { getEmergencyLocation } from "./locationService";
import type { EmergencyLocation } from "./locationService";
import { createAlert, getContactsOnce, RiskLevel } from "./firebase";
import { notifyAllContacts } from "./notifyContact";

// ---------------------------------------------------------------------------
// Tunables (starting points — tune against real data before relying on them)
// ---------------------------------------------------------------------------

const MODERATE_ANOMALY_THRESHOLD = 0.6;
const HIGH_ANOMALY_THRESHOLD = 0.85;

const LOW_BATTERY_THRESHOLD = 15; // %
const CRITICAL_BATTERY_THRESHOLD = 5; // %

const NO_RESPONSE_ESCALATION_MINUTES = 20;
const DEMO_NO_RESPONSE_SECONDS = 45; // short so it can be shown live

const EMERGENCY_COOLDOWN_MS = 5 * 60 * 1000; // Normal Mode only
const BASELINE_MIN_SAMPLES = 20; // backend requires at least 10

// ---------------------------------------------------------------------------
// Types and state
// ---------------------------------------------------------------------------

type Reason = "behavioral" | "low_battery";

type PendingCheck = {
  reason: Reason;
  sentAt: number;
  anomalyScore?: number;
} | null;

let currentUserId: string | null = null;
let demoMode = false;
let pendingCheck: PendingCheck = null;
let escalationTimer: ReturnType<typeof setTimeout> | null = null;
let lastEmergencyAt = 0;
let baselineBuffer: BehavioralSample[] = [];

export function initRiskEngine(userId: string, isDemoMode: boolean) {
  currentUserId = userId;
  demoMode = isDemoMode;
}

export function isCheckPending(): boolean {
  return pendingCheck !== null;
}

function clearPending() {
  pendingCheck = null;
  if (escalationTimer) {
    clearTimeout(escalationTimer);
    escalationTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Entry point — called by the Dashboard and the background task
// ---------------------------------------------------------------------------

export async function onBackgroundSample(sample: BehavioralSample): Promise<void> {
  if (!currentUserId) {
    console.log("GuardianAI: risk engine has no authenticated user.");
    return;
  }

  // Demo Mode: a newly chosen scenario replaces any unanswered check.
  if (demoMode && pendingCheck) {
    console.log("GuardianAI: Demo scenario replaces the pending safety check.");
    clearPending();
  }

  // A check is waiting. The timer normally handles escalation; this is the
  // backup path in case a sample arrives after the deadline.
  if (pendingCheck) {
    const minutesWaiting = (Date.now() - pendingCheck.sentAt) / 60000;
    if (minutesWaiting >= NO_RESPONSE_ESCALATION_MINUTES) {
      await escalatePending();
    }
    return; // never stack a second check on top of an open one
  }

  if (demoMode) {
    await handleDemoScenario(sample);
    return;
  }

  // Normal Mode
  const handled = await checkLowBattery(sample);
  if (handled) return;

  await checkBehavioralAnomaly(sample);
}

async function escalatePending() {
  if (!pendingCheck) return;
  const { reason, anomalyScore } = pendingCheck;
  console.log("GuardianAI: no response received. Escalating.");
  clearPending();
  await triggerEmergency(reason, anomalyScore);
}

// ---------------------------------------------------------------------------
// Demo Mode (deterministic scenarios)
// ---------------------------------------------------------------------------

async function handleDemoScenario(sample: BehavioralSample): Promise<void> {
  console.log("GuardianAI Demo Mode sample:", sample);

  if (!sample.isCharging && sample.batteryLevel <= CRITICAL_BATTERY_THRESHOLD) {
    await triggerEmergency("low_battery");
    return;
  }

  if (!sample.isCharging && sample.batteryLevel <= LOW_BATTERY_THRESHOLD) {
    await sendSafetyCheck("low_battery");
    return;
  }

  // High anomaly: very long inactivity and almost no movement -> emergency
  if (sample.inactivityMinutes >= 300 && sample.movementLevel <= 0.01) {
    await triggerEmergency("behavioral", 0.95);
    return;
  }

  // Abnormal inactivity / reduced movement / no response -> "Are you safe?"
  if (sample.inactivityMinutes >= 60 || sample.movementLevel <= 0.05) {
    await sendSafetyCheck("behavioral", 0.7);
    return;
  }

  console.log("GuardianAI Demo Mode: normal behavior, no alert.");
}

// ---------------------------------------------------------------------------
// Normal Mode: real AI analysis
// ---------------------------------------------------------------------------

async function checkBehavioralAnomaly(sample: BehavioralSample) {
  if (!currentUserId) return;

  try {
    const result = await predictAnomaly(currentUserId, sample);
    console.log("GuardianAI AI result:", result);

    if (!result.baselineReady) {
      await collectForBaseline(sample);
      return;
    }

    const riskLevel = contextualRiskLevel(result.anomalyScore, sample);
    console.log("GuardianAI contextual risk:", riskLevel);

    if (riskLevel === "high") {
      await triggerEmergency("behavioral", result.anomalyScore);
    } else if (riskLevel === "moderate") {
      await sendSafetyCheck("behavioral", result.anomalyScore);
    }
  } catch (error) {
    // A backend failure must never stop the safety system.
    console.error("GuardianAI AI analysis failed:", error);
  }
}

/**
 * While the backend has no baseline for this user, gather samples and train
 * once there are enough. The buffer lives in memory, so if the app process is
 * restarted before training, collection simply starts again.
 */
async function collectForBaseline(sample: BehavioralSample) {
  if (!currentUserId) return;

  baselineBuffer.push(sample);
  if (baselineBuffer.length > 200) baselineBuffer.shift();
  console.log(`GuardianAI: baseline samples ${baselineBuffer.length}/${BASELINE_MIN_SAMPLES}`);

  if (baselineBuffer.length >= BASELINE_MIN_SAMPLES) {
    try {
      await trainBaseline(currentUserId, baselineBuffer);
      console.log("GuardianAI: baseline trained.");
      baselineBuffer = [];
    } catch (error) {
      console.error("GuardianAI: baseline training failed:", error);
    }
  }
}

/**
 * Optional helper: trains the backend on synthetic "typical day" samples so
 * Normal Mode works immediately (useful for a presentation). Wire it to a
 * button if you want it, e.g. in Settings. It is NOT real user data.
 */
export async function seedSyntheticBaseline(userId: string): Promise<void> {
  const rand = (min: number, max: number) => min + Math.random() * (max - min);
  const samples: BehavioralSample[] = Array.from({ length: 40 }, (_, i) => ({
    inactivityMinutes: rand(5, 45),
    movementLevel: rand(0.25, 0.6),
    screenUnlocksLastHour: Math.round(rand(2, 10)),
    batteryLevel: Math.round(rand(35, 95)),
    isCharging: Math.random() < 0.2,
    hourOfDay: 8 + (i % 14),
  }));
  await trainBaseline(userId, samples);
}

// ---------------------------------------------------------------------------
// Contextual risk assessment
// ---------------------------------------------------------------------------

function contextualRiskLevel(anomalyScore: number, sample: BehavioralSample): RiskLevel {
  const longInactivity = sample.inactivityMinutes > 120;
  const noMovement = sample.movementLevel < 0.05;
  // Being this inactive during normal waking hours is more suspicious than at night.
  const wakingHours = sample.hourOfDay >= 9 && sample.hourOfDay <= 22;

  let score = anomalyScore;
  if (longInactivity) score += 0.1;
  if (noMovement) score += 0.1;
  if (wakingHours) score += 0.05;

  if (score >= HIGH_ANOMALY_THRESHOLD) return "high";
  if (score >= MODERATE_ANOMALY_THRESHOLD) return "moderate";
  return "low";
}

// ---------------------------------------------------------------------------
// Low-battery mechanism. Returns true if it handled the sample.
// ---------------------------------------------------------------------------

async function checkLowBattery(sample: BehavioralSample): Promise<boolean> {
  if (sample.isCharging) return false;

  if (sample.batteryLevel <= CRITICAL_BATTERY_THRESHOLD) {
    await triggerEmergency("low_battery");
    return true;
  }
  if (sample.batteryLevel <= LOW_BATTERY_THRESHOLD) {
    await sendSafetyCheck("low_battery");
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Safety confirmation ("Are you safe?")
// ---------------------------------------------------------------------------

async function sendSafetyCheck(reason: Reason, anomalyScore?: number) {
  if (pendingCheck) return;

  const check = { reason, sentAt: Date.now(), anomalyScore };
  pendingCheck = check;

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "GuardianAI",
        body:
          reason === "low_battery"
            ? "Your battery is low and you haven't checked in. Are you safe?"
            : "We noticed unusual inactivity. Are you safe?",
        data: { type: "safety_check", reason },
        categoryIdentifier: "safety_check",
        sound: "default",
      },
      trigger: null,
    });
  } catch (error) {
    console.error("GuardianAI: failed to send safety notification:", error);
  }

  // No-response escalation. Only fires if this same check is still open.
  const delayMs = demoMode
    ? DEMO_NO_RESPONSE_SECONDS * 1000
    : NO_RESPONSE_ESCALATION_MINUTES * 60 * 1000;

  if (escalationTimer) clearTimeout(escalationTimer);
  escalationTimer = setTimeout(() => {
    if (pendingCheck && pendingCheck.sentAt === check.sentAt) {
      escalatePending().catch((e) => console.error("GuardianAI: escalation failed", e));
    }
  }, delayMs);
}

export async function respondToSafetyCheck(response: "safe" | "not_safe") {
  if (!pendingCheck) {
    console.log("GuardianAI: no safety check is pending.");
    return;
  }

  const { reason, anomalyScore } = pendingCheck;
  clearPending();

  if (response === "not_safe") {
    await triggerEmergency(reason, anomalyScore);
    return;
  }

  // "YES, I'M SAFE": resets the event; keep a record in the alert history.
  if (currentUserId) {
    try {
      await createAlert({
        userId: currentUserId,
        alertType: "safety_check",
        riskLevel: "moderate",
        status: "resolved_safe",
        anomalyScore,
      });
    } catch (error) {
      console.warn("GuardianAI: could not record safe response:", error);
    }
  }
}

// ---------------------------------------------------------------------------
// Emergency escalation
// ---------------------------------------------------------------------------

async function triggerEmergency(reason: Reason, anomalyScore?: number): Promise<void> {
  if (!currentUserId) return;

  const now = Date.now();
  if (!demoMode && now - lastEmergencyAt < EMERGENCY_COOLDOWN_MS) {
    console.log("GuardianAI: emergency suppressed (recent emergency already sent).");
    return;
  }
  lastEmergencyAt = now;
  clearPending();

  // 1. Location
  let location: EmergencyLocation | null = null;
  try {
    // Both Demo Mode and Normal Mode use the device's real GPS location.
    // Demo Mode changes only the risk scenarios, not the location source.
    location = await getEmergencyLocation();
  } catch (error) {
    console.warn("GuardianAI: could not get location:", error);
  }

  // 2. Record the alert (a failure here must not stop the notifications)
  try {
    await createAlert({
      userId: currentUserId,
      alertType: reason === "low_battery" ? "low_battery" : "emergency",
      riskLevel: "high",
      status: "escalated",
      location,
      anomalyScore,
    });
  } catch (error) {
    console.error("GuardianAI: could not save alert:", error);
  }

  // 3. Notify the trusted contacts
  let totalContacts = 0;
  let sent = 0;
  try {
    const contacts = await getContactsOnce(currentUserId);
    totalContacts = contacts.length;
    const result = await notifyAllContacts(contacts, reason, anomalyScore, location);
    sent = result.sent;
    console.log(`GuardianAI: contacts notified ${sent}/${totalContacts}`);
  } catch (error) {
    console.error("GuardianAI: contact notification failed:", error);
  }

  // 4. Tell the user what actually happened (no false reassurance)
  let body: string;
  if (totalContacts === 0) {
    body = "Alert saved, but you have no emergency contacts. Add one in the Contacts tab.";
  } else if (sent > 0) {
    body = `${sent} of ${totalContacts} emergency contact(s) notified with your location.`;
  } else {
    body = "Alert saved, but no contact could be reached. Check your contacts' invites and your connection.";
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "GuardianAI — Emergency support activated",
        body,
        data: { type: "emergency", reason },
        sound: "default",
      },
      trigger: null,
    });
  } catch (error) {
    console.error("GuardianAI: emergency notification failed:", error);
  }
}
