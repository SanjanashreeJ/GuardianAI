"""
Per-user behavioral baseline using Isolation Forest.

Isolation Forest is a good fit here (see doc section 7): it's lightweight,
needs no labeled "emergency" examples (we never have real ones to train on),
and naturally produces an anomaly score from "how easily a point is isolated"
in the feature space of the user's own normal behavior.
"""
from __future__ import annotations
from typing import Dict, List
import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.preprocessing import StandardScaler

FEATURE_ORDER = [
    "inactivity_minutes",
    "movement_level",
    "screen_unlocks_last_hour",
    "battery_level",
    "is_charging",
    "hour_of_day",
    "notification_response_delay_min",
]


class BaselineStore:
    """Holds one (scaler, model) pair per user_id.

    NOTE: this is in-memory and per-process — fine for local dev/demo.
    For production, persist each user's fitted scaler+model (e.g. pickle to
    cloud storage, or refit periodically from stored Behavioral Data records
    in Firestore) so a backend restart doesn't wipe every user's baseline.
    """

    def __init__(self):
        self._scalers: Dict[str, StandardScaler] = {}
        self._models: Dict[str, IsolationForest] = {}
        self._train_scores_sorted: Dict[str, np.ndarray] = {}

    def has_baseline(self, user_id: str) -> bool:
        return user_id in self._models

    def fit(self, user_id: str, rows: List[List[float]]) -> None:
        X = np.array(rows, dtype=float)
        scaler = StandardScaler().fit(X)
        X_scaled = scaler.transform(X)

        # contamination is an assumption about what fraction of the *training*
        # window might itself be mildly unusual; keep it low since baseline
        # data should mostly reflect normal behavior.
        model = IsolationForest(
            n_estimators=200,
            contamination=0.05,
            random_state=42,
        ).fit(X_scaled)

        self._scalers[user_id] = scaler
        self._models[user_id] = model
        # Cache the model's raw decision_function scores on its own training
        # data. This lets us calibrate new samples against THIS user's
        # distribution instead of a fixed constant, which is what actually
        # makes the anomaly score meaningful per-person.
        self._train_scores_sorted[user_id] = np.sort(
            model.decision_function(X_scaled)
        )

    def score(self, user_id: str, row: List[float]) -> float:
        """Returns a 0-1 anomaly score (1 = most anomalous) via the empirical
        percentile of the new sample's raw score within the user's own
        training-score distribution. A sample that scores lower (more
        anomalous) than nearly all baseline samples approaches 1.0; a sample
        typical of the baseline approaches 0.0.
        """
        scaler = self._scalers[user_id]
        model = self._models[user_id]
        sorted_train = self._train_scores_sorted[user_id]

        x = scaler.transform([row])
        raw = model.decision_function(x)[0]

        # fraction of training scores <= raw (i.e. how "normal" this is
        # relative to what the baseline has seen)
        rank = np.searchsorted(sorted_train, raw, side="left")
        percentile_normal = rank / len(sorted_train)
        anomaly_score = 1.0 - percentile_normal
        return float(np.clip(anomaly_score, 0.0, 1.0))
