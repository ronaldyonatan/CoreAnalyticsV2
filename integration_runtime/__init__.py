"""Repository import path for the shared runtime, without duplicating its source."""
from pathlib import Path
__path__.append(str(Path(__file__).resolve().parents[1]/'voice-auth-backend/app/integration_runtime'))
