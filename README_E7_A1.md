# E7-A1: Identity Provider / Voice Split-Identity Isolation

Based on the supplied 119-file CoreAnalyticsV2 E7-A source snapshot.

## Observed condition

The password provider can opt into PostgreSQL, but `voice_auth_api.py`
continued to verify voices through BEAM and `session_security.issue_session`
created BEAM voice sessions even while PostgreSQL password login was selected.
`verify-archive` also relies on the BEAM voice identity.

## Changes

- `identity_provider.py`: add fail-closed `beam_voice_allowed()` selector.
- `voice_auth_api.py`: reject all voice routes with `503 PG_VOICE_NOT_MIGRATED` during PostgreSQL password preview, before any voice processing; invalid provider config yields `503 IDENTITY_CONFIG_ERROR`.
- `session_security.py`: defense-in-depth prevents direct BEAM voice session issuance while PostgreSQL preview selected.
- Offline contract test using Python standard library, without Flask, PostgreSQL or speaker model.

## Scope / non-goals

**This is NOT PostgreSQL voice migration, NOT PostgreSQL login cutover, and NOT
production readiness.** BEAM remains the default and its normal voice behavior
is unchanged in default mode. Do not turn on PG provider in production for this
patch alone. No SQL migration, no credentials, no register_blueprint changes.

## Apply

From the CoreAnalyticsV2 repo root:

```sh
unzip -o ~/Downloads/CoreAnalyticsV2-E7A1-Voice-Provider-Isolation.zip -d .
cd voice-auth-backend
python -m py_compile app/services/identity_provider.py app/routes/voice_auth_api.py app/services/session_security.py tools/e7a_voice_provider_boundary_test.py
PYTHONPATH=. python tools/e7a_voice_provider_boundary_test.py
```

## Next required steps

Bring Voice profile schema and sample/embedding storage into the native PG
identity model; implement verified native voice identity lookups; add authenticated
PG voice session creation; integration test duplicate detection, disabled users,
ownership, CSRF and rollback. Cutover requires migrating ALL runtime BEAM
consumers (not merely changing password provider).
