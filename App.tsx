import React, { useEffect, useState } from "react";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
} from "react-native";

import OnboardingScreen from "./src/screens/OnboardingScreen";
import AppNavigator from "./src/navigation/AppNavigator";
import {
  initRiskEngine,
  respondToSafetyCheck,
} from "./src/services/riskEngine";
import { auth, db } from "./src/services/firebase";
import {
  signInAnonymously,
  onAuthStateChanged,
} from "firebase/auth";
import {
  doc,
  setDoc,
} from "firebase/firestore";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

Notifications.setNotificationCategoryAsync("safety_check", [
  {
    identifier: "yes_safe",
    buttonTitle: "YES, I'M SAFE",
  },
  {
    identifier: "not_safe",
    buttonTitle: "I'M NOT SAFE",
  },
]);

async function registerForPushNotifications(userId: string) {
  try {
    console.log("GuardianAI: Starting push registration...");
    console.log("GuardianAI User ID:", userId);

    // STEP 1 — Notification permission
    const { status: existingStatus } =
      await Notifications.getPermissionsAsync();

    console.log(
      "GuardianAI notification permission:",
      existingStatus
    );

    let finalStatus = existingStatus;

    if (existingStatus !== "granted") {
      const { status } =
        await Notifications.requestPermissionsAsync();

      finalStatus = status;

      console.log(
        "GuardianAI permission after request:",
        finalStatus
      );
    }

    if (finalStatus !== "granted") {
      throw new Error(
        "Notification permission was not granted."
      );
    }

    // STEP 2 — EAS project ID
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;

    console.log(
      "GuardianAI EAS Project ID:",
      projectId
    );

    if (!projectId) {
      throw new Error(
        "EAS project ID was not found in the APK."
      );
    }

    // STEP 3 — Get Expo push token
    console.log(
      "GuardianAI: Requesting Expo push token..."
    );

    const tokenResponse =
      await Notifications.getExpoPushTokenAsync({
        projectId,
      });

    const pushToken = tokenResponse.data;

    console.log(
      "GuardianAI Expo Push Token:",
      pushToken
    );

    if (!pushToken) {
      throw new Error(
        "Expo returned an empty push token."
      );
    }

    // STEP 4 — Save token to Firestore
    console.log(
      "GuardianAI: Saving device to Firestore..."
    );

    await setDoc(
      doc(db, "devices", userId),
      {
        userId,
        pushToken,
        platform: "android",
        updatedAt: new Date(),
      },
      {
        merge: true,
      }
    );

    console.log(
      "GuardianAI: Push token saved successfully!"
    );

    return {
      success: true,
      message: "Push notification registration successful.",
    };
  } catch (error: any) {
    console.warn(
      "GuardianAI Push Registration ERROR:",
      error
    );

    return {
      success: false,
      message:
        error?.message ??
        String(error),
    };
  }
}

export default function App() {
  const [userId, setUserId] =
    useState<string | null>(null);

  const [onboarded, setOnboarded] =
    useState(false);

  const [onboardingLoaded, setOnboardingLoaded] =
    useState(false);

  const [baselineReady, setBaselineReady] =
    useState(false);

  const [pushStatus, setPushStatus] =
    useState("Starting...");

  useEffect(() => {
    let isMounted = true;

    AsyncStorage.getItem("guardianai_onboarded")
      .then((value) => {
        if (isMounted) {
          setOnboarded(value === "true");
          setOnboardingLoaded(true);
        }
      })
      .catch((error) => {
        console.warn("GuardianAI: Could not load onboarding status:", error);
        if (isMounted) {
          setOnboardingLoaded(true);
        }
      });

    const unsubscribeAuth =
      onAuthStateChanged(auth, async (user) => {
        if (user) {
          console.log(
            "GuardianAI Firebase Auth UID:",
            user.uid
          );

          setUserId(user.uid);

          initRiskEngine(
            user.uid,
            true
          );

          setPushStatus(
            "Registering this phone for notifications..."
          );

          const result =
            await registerForPushNotifications(
              user.uid
            );

          if (result.success) {
            setPushStatus(
              "✓ Notification device registered"
            );
          } else {
            setPushStatus(
              "⚠ " + result.message
            );
          }
        } else {
          console.log(
            "GuardianAI: No Firebase user. Signing in anonymously..."
          );

          setPushStatus(
            "Connecting to Firebase..."
          );

          try {
            await signInAnonymously(auth);
          } catch (err: any) {
            console.warn(
              "GuardianAI Anonymous sign-in failed:",
              err
            );

            setPushStatus(
              "Firebase sign-in failed: " +
                (err?.message ?? String(err))
            );
          }
        }
      });

    const subscription =
      Notifications.addNotificationResponseReceivedListener(
        (response) => {
          const action =
            response.actionIdentifier;

          if (action === "yes_safe") {
            respondToSafetyCheck("safe");
          } else if (
            action === "not_safe"
          ) {
            respondToSafetyCheck("not_safe");
          }
        }
      );

    return () => {
      isMounted = false;
      unsubscribeAuth();
      subscription.remove();
    };
  }, []);

  async function completeOnboarding() {
    try {
      await AsyncStorage.setItem("guardianai_onboarded", "true");
      setOnboarded(true);
    } catch (error) {
      console.warn("GuardianAI: Could not save onboarding status:", error);
      // Keep the user in the app for this session even if storage fails.
      setOnboarded(true);
    }
  }

  if (!userId || !onboardingLoaded) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" />
        <Text style={styles.loadingText}>
          Connecting to GuardianAI...
        </Text>
        <Text style={styles.statusText}>
          {pushStatus}
        </Text>
      </View>
    );
  }

  if (!onboarded) {
    return (
      <>
        <View style={styles.pushStatus}>
          <Text style={styles.pushStatusText}>
            {pushStatus}
          </Text>
        </View>

        <OnboardingScreen
          onComplete={completeOnboarding}
        />
      </>
    );
  }

  return (
    <>
      <View style={styles.pushStatus}>
        <Text style={styles.pushStatusText}>
          {pushStatus}
        </Text>
      </View>

      <AppNavigator
        userId={userId}
        baselineReady={baselineReady}
      />
    </>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 30,
  },

  loadingText: {
    marginTop: 15,
    fontSize: 16,
    fontWeight: "600",
  },

  statusText: {
    marginTop: 10,
    textAlign: "center",
    fontSize: 13,
    color: "#666",
  },

  pushStatus: {
    paddingTop: 35,
    paddingBottom: 8,
    paddingHorizontal: 16,
    backgroundColor: "#f1f3ff",
  },

  pushStatusText: {
    fontSize: 12,
    color: "#333",
    textAlign: "center",
  },
});