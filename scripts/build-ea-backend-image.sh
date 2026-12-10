#!/usr/bin/env bash
set -euo pipefail
umask 077

container=${1:?Provide the running voice-auth container}
target=${2:?Provide the complete target image tag}
route=${3:?Provide enterprise_architecture_api.py}
stage=$(mktemp -d)
trap 'rm -r -- "$stage"' EXIT

base_id=$(docker inspect --format '{{.Image}}' "$container")
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$base_id")
base="coreanalytics-ea-base:${base_id#sha256:}"
docker tag "$base_id" "$base"
docker cp "$container:/app/server.py" "$stage/server.py"
cp "$route" "$stage/enterprise_architecture_api.py"
python3 - "$stage/server.py" <<'PYTHON'
from pathlib import Path
import sys

server = Path(sys.argv[1])
code = server.read_text()
import_line = "from app.routes.enterprise_architecture_api import enterprise_architecture_bp"
register_line = "app.register_blueprint(enterprise_architecture_bp)"
if import_line not in code:
    anchor = "from app.routes.revenue_composition_api import revenue_composition_bp"
    if code.count(anchor) != 1:
        sys.exit("Cannot identify the current Flask blueprint imports")
    code = code.replace(anchor, f"{anchor}\n{import_line}", 1)
if register_line not in code:
    anchor = "app.register_blueprint(revenue_composition_bp)"
    if code.count(anchor) != 1:
        sys.exit("Cannot identify the current Flask blueprint registration")
    code = code.replace(anchor, f"{anchor}\n{register_line}", 1)
server.write_text(code)
PYTHON
cat > "$stage/Dockerfile" <<'DOCKERFILE'
ARG BASE
FROM ${BASE}
COPY --chmod=0644 server.py /app/server.py
COPY --chmod=0644 enterprise_architecture_api.py /app/app/routes/
DOCKERFILE
docker build --network none --pull=false --platform "$platform" --build-arg "BASE=$base" -t "$target" "$stage"
docker run --rm --network none --platform "$platform" -e CORE_STUDIO_RUNTIME_ROLE=native-worker --entrypoint python "$target" -c \
    'import ast; from pathlib import Path; ast.parse(Path("/app/server.py").read_text()); from app.routes.enterprise_architecture_api import enterprise_architecture_bp; assert enterprise_architecture_bp.name == "enterprise_architecture"'
