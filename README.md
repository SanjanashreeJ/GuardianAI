# GuardianAI

An Android app that detects possible distress when you can't press SOS.
It learns what is normal for each user from low-intrusion phone signals
(inactivity, movement, battery, time of day), scores deviations with a
per-user Isolation Forest, and asks "Are you safe?" before alerting anyone.
If the user reports danger or doesn't reply, it takes a GPS fix, saves an
alert, and pushes a Google Maps link to trusted contacts.

**Stack:** React Native (Expo), TypeScript · FastAPI, scikit-learn · Firebase (Auth, Firestore) · ntfy push

**Paper:** https://doi.org/10.5281/zenodo.24259070

## Status
Working prototype. The model was evaluated on synthetic data only
(`evaluate_model.py`); real-user evaluation, background reliability and
latency are not yet measured.

## Limitations
- Baselines are stored in server memory and are lost on restart.
- ntfy topics act as shared secrets on a public server.
- Inactivity is measured from interaction with the app, not the whole device.
