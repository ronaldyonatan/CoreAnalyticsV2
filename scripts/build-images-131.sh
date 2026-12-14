#!/usr/bin/env bash
# Only allowlisted runtime files go into release images.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
base=172.16.20.178/coreanalytics
previous=v1.3.0-ea-95c87f6
stage=$(mktemp -d /tmp/coreanalytics-build-131.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
for name in studio-worker voice-dashboard; do
  docker image inspect "$base/$name:$previous" >/dev/null 2>&1 || docker pull --platform linux/amd64 "$base/$name:$previous"
done
mkdir -p "$stage/backend/app/routes" "$stage/backend/app/services" "$stage/web"
app=voice-auth-backend/app
cp "$app/studio_native_runtime.py" "$stage/backend/app/"
cp "$app/routes/"{c1_studio_native_connections_api,enterprise_architecture_api,studio_historical_validation_api}.py "$stage/backend/app/routes/"
cp "$app/services/"{ea_invitation_queue,ea_narrative_security,ea_meeting_actions,ea_task_details,studio_chart_query,studio_dashboard_designer,studio_historical_validation}.py "$stage/backend/app/services/"
cat > "$stage/backend/Dockerfile" <<'EOF'
ARG BASE
FROM ${BASE}
COPY --chmod=0755 app/ /app/app/
ENV C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW=off C1_STUDIO_NATIVE_SQL_QUERY_SAVE=off
EOF
docker build --pull=false --network none --platform linux/amd64 --build-arg "BASE=$base/studio-worker:$previous" -t coreanalytics-131-auth:candidate "$stage/backend"
docker run --rm --pull never --network none --platform linux/amd64 -e CORE_STUDIO_RUNTIME_ROLE=native-worker \
 -e STUDIO_HISTORICAL_MODE=oss -e STUDIO_PARQUET_STORAGE=oss --entrypoint python coreanalytics-131-auth:candidate -c '
from flask import Flask
from app.routes.enterprise_architecture_api import enterprise_architecture_bp
from app.services.ea_invitation_worker import deliver
from app.studio_native_runtime import register_native_studio
app=Flask(__name__)
app.register_blueprint(enterprise_architecture_bp)
register_native_studio(app)
response=app.test_client().get("/api/studio/historical-validation/overview")
assert response.status_code==403 and response.json["code"]=="VALIDATION_ACCESS_DENIED", response.status_code'
bash scripts/build-dashboard-131.sh
cp -R voice-dashboard/dist "$stage/web/"
printf '1.3.1\n' > "$stage/web/dist/coreanalytics-version.txt"
cat > "$stage/web/Dockerfile" <<'EOF'
ARG BASE
FROM ${BASE}
COPY --chmod=0755 dist/ /usr/share/nginx/html/
EOF
docker build --pull=false --network none --platform linux/amd64 --build-arg "BASE=$base/voice-dashboard:$previous" -t coreanalytics-131-web:candidate "$stage/web"
docker build --platform linux/amd64 -t coreanalytics-131-reader:candidate data-studio-worker/reader
docker run --rm --pull never --network none --platform linux/amd64 --entrypoint python \
 -v "$PWD/data-studio-worker/reader/tests:/opt/reader/tests:ro" coreanalytics-131-reader:candidate \
 -m unittest discover -s tests -p 'test_*.py'
echo 'Image 1.3.1 siap untuk verifikasi rilis.'
