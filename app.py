"""
GuardianAI ML Backend
----------------------
Exposes:
  POST /baseline/train   -> trains/updates a per-user Isolation Forest baseline
  POST /predict          -> returns an anomaly score for a new behavioral sample
  GET  /health           -> health check

Run locally:
  uvicorn app:app --reload --port 8000

Deploy (free tier): push this folder to GitHub, connect to Render/Koyeb as a
Python web service. Start command: uvicorn app:app --host 0.0.0.0 --port $PORT
"""
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from typing import List, Optional
import os

from model import BaselineStore, FEATURE_ORDER

app = FastAPI(title="GuardianAI Anomaly Detection Service", version="0.1.0")

# In-memory store for demo purposes. Swap for a persistent store (e.g. a
# small DB or serialized models in cloud storage) before production use —
# this resets whenever the free-tier instance spins down/restarts.
store = BaselineStore()


class BehavioralSample(BaseModel):
    """One feature vector describing a window of user behavior.

    All fields are non-intrusive, aggregate signals (see doc section 6/16) —
    never raw content, audio, or camera data.
    """
    user_id: str
    inactivity_minutes: float = Field(..., description="Minutes since last phone interaction")
    movement_level: float = Field(..., description="0-1 normalized accelerometer activity level")
    screen_unlocks_last_hour: float = 0.0
    battery_level: float = Field(..., ge=0, le=100)
    is_charging: bool = False
    hour_of_day: float = Field(..., ge=0, le=23)
    notification_response_delay_min: Optional[float] = Field(
        None, description="Minutes taken to respond to last safety notification, if any"
    )


class TrainRequest(BaseModel):
    user_id: str
    samples: List[BehavioralSample] = Field(..., min_items=10)


class PredictResponse(BaseModel):
    user_id: str
    anomaly_score: float  # 0 (normal) to 1 (highly anomalous)
    is_anomalous: bool
    baseline_ready: bool


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/baseline/train")
def train_baseline(req: TrainRequest):
    rows = [_sample_to_vector(s) for s in req.samples]
    store.fit(req.user_id, rows)
    return {"user_id": req.user_id, "trained_on": len(rows), "status": "baseline updated"}


@app.post("/predict", response_model=PredictResponse)
def predict(sample: BehavioralSample):
    if not store.has_baseline(sample.user_id):
        # No baseline yet -> cannot assess anomaly; caller should treat as
        # "still learning" and not escalate risk based on this signal alone.
        return PredictResponse(
            user_id=sample.user_id,
            anomaly_score=0.0,
            is_anomalous=False,
            baseline_ready=False,
        )

    vector = _sample_to_vector(sample)
    score = store.score(sample.user_id, vector)
    return PredictResponse(
        user_id=sample.user_id,
        anomaly_score=score,
        is_anomalous=score >= 0.6,
        baseline_ready=True,
    )


def _sample_to_vector(s: BehavioralSample) -> List[float]:
    """Keep feature order consistent between training and inference."""
    return [
        s.inactivity_minutes,
        s.movement_level,
        s.screen_unlocks_last_hour,
        s.battery_level,
        1.0 if s.is_charging else 0.0,
        s.hour_of_day,
        s.notification_response_delay_min if s.notification_response_delay_min is not None else -1.0,
    ]


assert _sample_to_vector.__annotations__  # keep linters quiet about unused import path
assert FEATURE_ORDER  # sanity: model.py defines the canonical feature order
