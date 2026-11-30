# Phase 3F2C: expiry predicate read-only verification

Adds only `tools/phase3f2c_ttl_readonly_test.py` and this README. No modified source.

Run from `~/CoreAnalyticsV2/voice-auth-backend`:

```bash
PYTHONPATH=. python tools/phase3f2c_ttl_readonly_test.py
```

Requires local PostgreSQL at `127.0.0.1:5433`, role `coreanalytics_app`, database `coreanalytics` and an existing read-only connection implementation. Prompts securely for the role password. Does **not** need Flask port 5011 or the reset feature enabled.

Checks:
1. The actual installed repository still has explicit `expires_at > clock_timestamp() AT TIME ZONE 'Asia/Jakarta'` in both OTP verification and reset-token consumption (including consumption revalidation).
2. Actual PostgreSQL comparison rejects timestamps 1 second before and exactly equal to now, accepts +1 second.
3. Aggregate number of historical expired/unexpired challenge rows for the disposable test account.

Limitations: This does **not** provide a dynamic HTTP test of a real expired OTP. Such a test needs a new OTP and passing time, or a separate disposable DB/controlled clock environment. Do not label full TTL security tested merely on this PASS.

No production, BEAM, port 5001 or passwords are modified. Reset gate should remain disabled.
