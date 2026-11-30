"""Run the existing C1 HTTP-guard suite without importing audio native libraries.

Test-only bootstrap: replaces the heavy speaker engine import with a sentinel.
No production source changes, database access or external HTTP traffic added.
The existing suite still tests the real management blueprint and its HTTP guards.
"""
from __future__ import annotations

import sys
from pathlib import Path
from types import ModuleType
from unittest.mock import patch


class _ForbiddenVoiceEngine:
    def __getattr__(self, attribute):
        raise RuntimeError(
            'C1 HTTP guard tests must not invoke voice engine: ' + attribute
        )


def main() -> int:
    if not Path('app/routes/management_api.py').is_file():
        raise SystemExit('FAIL: run from voice-auth-backend root')
    if not Path('tests/test_c1_clean_staging_http_guards.py').is_file():
        raise SystemExit('FAIL: extract the original HTTP guard test ZIP first')

    # Prevent speechbrain->torch/torchaudio binary loading while importing
    # management_api. A loud sentinel prohibits use of the voice engine.
    fake = ModuleType('app.services.speaker_engine')
    fake.speaker_engine = _ForbiddenVoiceEngine()
    with patch.dict(sys.modules, {'app.services.speaker_engine': fake}):
        from tests.run_c1_clean_staging_http_guards import main as test_main
        return test_main()


if __name__ == '__main__':
    sys.exit(main())
