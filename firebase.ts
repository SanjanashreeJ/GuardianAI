/**
 * firebase.ts
 * GuardianAI Firebase initialization and helpers
 */

import { initializeApp, getApps, getApp } from "firebase/app";

import {
  getFirestore,
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  serverTimestamp,
  query,
  where,
  orderBy,
  onSnapshot,
} from "firebase/firestore";

import {
  initializeAuth,
  getAuth,
} from "firebase/auth";
// Firebase 10.13's React Native runtime exports this, but its public
// TypeScript declarations may omit it.
// @ts-ignore
import { getReactNativePersistence } from "firebase/auth";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { EmergencyLocation } from "./locationService";

const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Persist Firebase Auth sessions across app restarts on React Native.
let authInstance;
try {
  authInstance = initializeAuth(app, {
    persistence: getReactNativePersistence(AsyncStorage),
  });
} catch {
  // Auth may already have been initialized elsewhere in the app.
  authInstance = getAuth(app);
}

export const auth = authInstance;
export const db = getFirestore(app);

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined)
  ) as T;
}

// --- Emergency Contacts --------------------------------------------------

export interface EmergencyContact {
  id?: string;
  userId: string;
  name: string;
  relationship: string;
  phone: string;
  ntfyTopic?: string;
}

export async function addEmergencyContact(
  contact: Omit<EmergencyContact, "id">
) {
  return addDoc(
    collection(db, "emergencyContacts"),
    stripUndefined(contact)
  );
}

export async function setContactTopic(
  contactId: string,
  ntfyTopic: string
) {
  return updateDoc(
    doc(db, "emergencyContacts", contactId),
    { ntfyTopic }
  );
}

export async function deleteEmergencyContact(contactId: string) {
  return deleteDoc(
    doc(db, "emergencyContacts", contactId)
  );
}

export function subscribeToEmergencyContacts(
  userId: string,
  callback: (contacts: EmergencyContact[]) => void
) {
  const q = query(
    collection(db, "emergencyContacts"),
    where("userId", "==", userId)
  );

  return onSnapshot(q, (snap) => {
    callback(
      snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as any),
      }))
    );
  });
}

export async function getContactsOnce(
  userId: string
): Promise<EmergencyContact[]> {
  const snap = await getDocs(
    query(
      collection(db, "emergencyContacts"),
      where("userId", "==", userId)
    )
  );

  return snap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as any),
  }));
}

// --- Alerts ---------------------------------------------------------------

export type RiskLevel = "low" | "moderate" | "high";

export type AlertType =
  | "safety_check"
  | "emergency"
  | "low_battery";

export type AlertStatus =
  | "open"
  | "resolved_safe"
  | "escalated";

export interface AlertEvent {
  id?: string;
  userId: string;
  alertType: AlertType;
  riskLevel: RiskLevel;
  status: AlertStatus;
  location?: EmergencyLocation | null;
  anomalyScore?: number;
  createdAt?: unknown;
}

export async function createAlert(
  alert: Omit<AlertEvent, "id" | "createdAt">
) {
  return addDoc(collection(db, "alerts"), {
    ...stripUndefined(
      alert as Record<string, unknown>
    ),
    createdAt: serverTimestamp(),
  });
}

export async function updateAlertStatus(
  alertId: string,
  status: AlertStatus
) {
  return updateDoc(
    doc(db, "alerts", alertId),
    { status }
  );
}

export function subscribeToAlertHistory(
  userId: string,
  callback: (alerts: AlertEvent[]) => void
) {
  const q = query(
    collection(db, "alerts"),
    where("userId", "==", userId),
    orderBy("createdAt", "desc")
  );

  return onSnapshot(
    q,
    (snap) => {
      callback(
        snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as any),
        }))
      );
    },
    (error) => {
      console.warn(
        "GuardianAI: alert history query failed",
        error
      );
    }
  );
}

// --- Behavioral Data ------------------------------------------------------

export async function logBehavioralSample(
  userId: string,
  sample: Record<string, unknown>
) {
  return addDoc(
    collection(db, "behavioralData"),
    {
      userId,
      ...stripUndefined(sample),
      timestamp: serverTimestamp(),
    }
  );
}
