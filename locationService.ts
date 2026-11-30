/**
 * locationService.ts
 * -------------------
 * Fetches location only when needed for an emergency event.
 * Uses a fresh high-accuracy GPS fix when possible and clearly marks
 * a last-known position as a fallback.
 */
import * as Location from "expo-location";

export interface EmergencyLocation {
  latitude: number;
  longitude: number;
  timestamp: number;
  isLastKnown: boolean;
  mapLink: string;
}

const GPS_TIMEOUT_MS = 15000;

export async function requestLocationPermission(): Promise<boolean> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    return status === "granted";
  } catch (error) {
    console.warn("GuardianAI: location permission request failed:", error);
    return false;
  }
}

/**
 * Gets a fresh high-accuracy GPS position, waiting up to 15 seconds.
 * If a fresh fix is unavailable, falls back to the device's last-known
 * position and marks it with isLastKnown: true.
 *
 * Returns null when permission is denied or no location is available.
 */
export async function getEmergencyLocation(): Promise<EmergencyLocation | null> {
  const hasPermission = await requestLocationPermission();

  if (!hasPermission) {
    console.warn("GuardianAI: location permission not granted.");
    return null;
  }

  try {
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      }),
      new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), GPS_TIMEOUT_MS)
      ),
    ]);

    if (fresh) {
      return toEmergencyLocation(fresh, false);
    }

    console.warn(
      "GuardianAI: fresh GPS fix timed out; trying last-known location."
    );
  } catch (error) {
    console.warn(
      "GuardianAI: fresh GPS fix failed; trying last-known location.",
      error
    );
  }

  try {
    const lastKnown = await Location.getLastKnownPositionAsync();

    if (!lastKnown) {
      console.warn("GuardianAI: no last-known location is available.");
      return null;
    }

    return toEmergencyLocation(lastKnown, true);
  } catch (error) {
    console.warn("GuardianAI: could not retrieve last-known location:", error);
    return null;
  }
}

function toEmergencyLocation(
  pos: Location.LocationObject,
  isLastKnown: boolean
): EmergencyLocation {
  const { latitude, longitude } = pos.coords;

  return {
    latitude,
    longitude,
    timestamp: pos.timestamp,
    isLastKnown,
    mapLink: `https://maps.google.com/?q=${latitude},${longitude}`,
  };
}
