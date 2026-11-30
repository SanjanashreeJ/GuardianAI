/**
 * notifyContact.ts  (NEW FILE — mobile/src/services/notifyContact.ts)
 * --------------------------------------------------------------------
 * Sends emergency notifications from this phone straight to each trusted
 * contact's phone through ntfy.sh. No Cloud Function, no Blaze plan, no FCM
 * token exchange.
 *
 * Each contact has a private, random `ntfyTopic` stored on their
 * emergencyContacts document. The contact subscribes to that topic once
 * (via the invite link sent from the Contacts screen); after that every
 * alert reaches them automatically.
 *
 * Limits worth knowing:
 *  - The topic name is the only secret on the public ntfy server, so keep
 *    it long and random (the Contacts screen does this).
 *  - Needs internet on the sending phone at the moment of escalation.
 */
import type { EmergencyLocation } from "./locationService";

const NTFY_BASE = "https://ntfy.sh";
const REQUEST_TIMEOUT_MS = 10000;

export type EmergencyReason = "behavioral" | "low_battery";

async function postToTopic(
  topic: string,
  body: string,
  headers: Record<string, string>
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${NTFY_BASE}/${encodeURIComponent(topic)}`, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    return res.ok;
  } catch (err) {
    console.warn("GuardianAI: ntfy request failed", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Lets the user verify a contact has subscribed before relying on them. */
export async function sendTestPing(topic: string, userLabel = "GuardianAI user"): Promise<boolean> {
  return postToTopic(
    topic,
    `This is a test from GuardianAI. ${userLabel} added you as an emergency contact. If you can read this, alerts will reach you.`,
    {
      Title: "GuardianAI Test",
      Tags: "white_check_mark",
    }
  );
}

export async function notifyContactDirect(params: {
  ntfyTopic: string;
  reason: EmergencyReason;
  anomalyScore?: number;
  location?: EmergencyLocation | null;
}): Promise<boolean> {
  const { ntfyTopic, reason, anomalyScore, location } = params;
  if (!ntfyTopic) return false;

  const locationLine = location
    ? `${location.isLastKnown ? "Last known location" : "Location"}: ${location.mapLink}`
    : "Location unavailable.";

  const scoreLine =
    typeof anomalyScore === "number"
      ? `, anomaly ${Math.round(anomalyScore * 100)}%`
      : "";

  const body =
    `GuardianAI: possible emergency detected (${reason.replace("_", " ")}${scoreLine}). ` +
    locationLine;

  const headers: Record<string, string> = {
    Title: "GuardianAI Emergency Alert",
    Priority: "urgent",
    Tags: "warning,rotating_light",
  };
  // Tapping the notification opens the location straight in Google Maps.
  if (location?.mapLink) headers.Click = location.mapLink;

  return postToTopic(ntfyTopic, body, headers);
}

/**
 * Notifies every contact that has a topic. Returns how many were sent and
 * how many were skipped (no topic, or the request failed).
 */
export async function notifyAllContacts(
  contacts: Array<{ name: string; ntfyTopic?: string }>,
  reason: EmergencyReason,
  anomalyScore: number | undefined,
  location: EmergencyLocation | null | undefined
): Promise<{ sent: number; skipped: number }> {
  let sent = 0;
  let skipped = 0;

  await Promise.all(
    contacts.map(async (contact) => {
      if (!contact.ntfyTopic) {
        console.warn(`GuardianAI: ${contact.name} has no alert topic; skipping.`);
        skipped += 1;
        return;
      }
      const ok = await notifyContactDirect({
        ntfyTopic: contact.ntfyTopic,
        reason,
        anomalyScore,
        location,
      });
      if (ok) sent += 1;
      else skipped += 1;
    })
  );

  return { sent, skipped };
}
