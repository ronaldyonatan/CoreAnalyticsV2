# E7-A2C1 — BEAM Voice Migration Readiness (read-only)

No DB migration, no POST writes to PostgreSQL, no Flask route or production configuration changes. This package contains only new files.

## Install and offline test

```bash
cd ~/CoreAnalyticsV2
unzip -n ~/Downloads/CoreAnalyticsV2-E7A2C1-Voice-Migration-Preflight.zip -d .
cd voice-auth-backend
PYTHONPATH=. python tools/e7a2c1_voice_preflight_test.py
```

## On your workstation with BEAM API configuration, run locally

**Biometric access warning:** The command reads existing voice embeddings into memory from the existing BEAM API. Only run in an approved, access-controlled environment. It never saves or prints personal identifiers, embeddings, WAV files, or raw API responses. Do not redirect process debug logs to unprotected storage. Do not publish the output with identifying operational details.

```bash
PYTHONPATH=. python tools/e7a2c1_beam_voice_preflight.py --confirm-read-beam-voice
```

The script intentionally fails when the BEAM API doesn't supply fields needed by PostgreSQL schema (e.g. `model_name`, `model_version`, `voice_sample_id`) rather than guessing. A BLOCKED result is a **mapping task**, not a reason to bypass validation. It reports aggregate counts only. Active profiles are an incomplete migration snapshot: historical/revoked users and sample records require a separate authorized export design.

Important: This tool assumes `CoreVoiceProfileActive` and `CoreVoiceSampleList` are read endpoints according to the application's CoreAPI contract. No credentials are bundled or newly created. No audio or biometric data is transferred to PostgreSQL at this stage. BEAM is still the production provider; E7-A1 isolation remains in force.
