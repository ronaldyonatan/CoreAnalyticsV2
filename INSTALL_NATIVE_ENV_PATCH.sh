#!/usr/bin/env bash
# Safe patch installer, read from inside the ZIP with `unzip -p ZIP ... | bash`.
set -euo pipefail
ZIP="${PATCH_ZIP:-$HOME/Downloads/CoreAnalyticsV2-Native-Env-Unified.zip}"
if [[ "$(basename "$PWD")" != 'CoreAnalyticsV2' || ! -d voice-auth-backend || ! -d scripts ]]; then
  echo 'STOP: run from ~/CoreAnalyticsV2, the repository root' >&2
  exit 2
fi
if [[ ! -f "$ZIP" ]]; then
  echo 'STOP: ZIP not found in Downloads; set PATCH_ZIP to its full path' >&2
  exit 2
fi
if [[ ! -x voice-auth-backend/.venv-local-full/bin/python ]]; then
  echo 'STOP: missing active local Python env' >&2
  exit 2
fi
if ! voice-auth-backend/.venv-local-full/bin/python -c 'from dotenv import dotenv_values' >/dev/null 2>&1; then
  echo 'STOP: python-dotenv is missing in the existing Python env; no files changed' >&2
  exit 2
fi
check_file() {
  local file="$1" expected="$2" actual
  if [[ ! -f "$file" ]]; then echo "STOP: missing $file" >&2; return 2; fi
  actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  if [[ "$actual" != "$expected" ]]; then
    echo "STOP: $file differs from the Codex handoff; no overwrite performed" >&2
    return 2
  fi
}
check_file scripts/c1_studio_native_complete_one_pass.py 2476bd042c833d25c1b5bf43106ef796a5a847b09b242f374d3903603ac20dbf
check_file scripts/c1_studio_final_native_one_pass.py 1112734451cbfd93f1234879d3e84724109300245ad35e046fd4dbe73e0bb953
for item in scripts/c1_studio_env.py scripts/setup_c1_studio_local_env.py scripts/test_c1_studio_env.py; do
  if [[ -e "$item" ]]; then echo "STOP: new file already exists ($item), manual review required" >&2; exit 2; fi
done
cp -p scripts/c1_studio_native_complete_one_pass.py scripts/c1_studio_native_complete_one_pass.py.before_native_env_patch
cp -p scripts/c1_studio_final_native_one_pass.py scripts/c1_studio_final_native_one_pass.py.before_native_env_patch
unzip -o -q "$ZIP" -d .
voice-auth-backend/.venv-local-full/bin/python -m py_compile \
  scripts/c1_studio_env.py scripts/setup_c1_studio_local_env.py scripts/test_c1_studio_env.py \
  scripts/c1_studio_native_complete_one_pass.py scripts/c1_studio_final_native_one_pass.py
( cd scripts && ../voice-auth-backend/.venv-local-full/bin/python -m unittest -q test_c1_studio_env )
echo 'PASS NATIVE_ENV_PATCH_INSTALLED; no DB migration, Docker/Compose edit, or scheduler changes'
echo 'NEXT (once): voice-auth-backend/.venv-local-full/bin/python scripts/setup_c1_studio_local_env.py'
