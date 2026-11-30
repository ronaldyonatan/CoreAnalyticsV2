# C1-H3-D Advisory Lock Probe

Run from `~/CoreAnalyticsV2/voice-auth-backend`:

`PYTHONPATH=. python tools/phase3gc1h3d_advisory_probe.py`

The probe uses two PostgreSQL transactions in READ ONLY mode to test that the same advisory lock key cannot be acquired concurrently and is released by rollback. It does **not** claim that authorization concurrency is fixed. No existing file is overwritten; the ZIP contains only one new test script. Keep `CORE_IDENTITY_PG_MANAGEMENT_C1_WRITE` disabled.
