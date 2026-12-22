#!/bin/bash
# Disposable local SQL source. No published ports or application configuration changes.
set -euo pipefail
cd "$(dirname "$0")/.."
export DOCKER_CONTEXT=desktop-linux
[[ $(cat .env.native-mode) == STUDIO_COMPOSE_TARGET=1 && $(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}') == unix://* ]]
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export QA_SECRET="$(openssl rand -hex 24)"
api=coreanalyticsv2-voice-auth-1
source_id=$(docker run --pull never -d --rm --network coreanalyticsv2_default -e POSTGRES_PASSWORD postgres:16)
trap 'docker stop -t 2 "$source_id" >/dev/null' EXIT
for attempt in {1..35}; do
  if docker exec "$source_id" pg_isready -h 127.0.0.1 -q; then break; fi
  sleep 1
done
ip=$(docker inspect --format '{{(index .NetworkSettings.Networks "coreanalyticsv2_default").IPAddress}}' "$source_id")
docker exec -u postgres "$source_id" sh -ec '
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=studio-source.test" -addext "subjectAltName=DNS:studio-source.test" -keyout "$PGDATA/server.key" -out "$PGDATA/server.crt" 2>/dev/null
  chmod 600 "$PGDATA/server.key"
'
docker exec -i "$source_id" psql -q -X -U postgres -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE source_reader LOGIN PASSWORD '$QA_SECRET';
CREATE TABLE public.sales(branch text, amount integer);
INSERT INTO public.sales VALUES ('Jakarta',450),('Surabaya',350),('Jakarta',200);
GRANT SELECT ON public.sales TO source_reader;
ALTER SYSTEM SET ssl='on';
SELECT pg_reload_conf();
SQL
export QA_CERT="$(docker exec "$source_id" sh -c 'cat "$PGDATA/server.crt"')"
docker exec -i -e QA_SECRET -e QA_CERT -e QA_IP="$ip" "$api" python - <<'PY'
import os, json, tempfile, uuid
from app.routes.local_organization_studio import connection, query, transform, Problem
org = uuid.uuid4()
ip = os.environ['QA_IP']
with tempfile.NamedTemporaryFile() as ca:
    ca.write(os.environ['QA_CERT'].encode()+b'\n')
    ca.flush()
    source = dict(kind='postgresql', ip=ip, database='postgres')
    os.environ.update(C1_STUDIO_NATIVE_POSTGRES_TLS_ENDPOINT=ip+':5432',
                      C1_STUDIO_NATIVE_POSTGRES_TLS_NAME='studio-source.test',
                      C1_STUDIO_NATIVE_POSTGRES_TLS_CA=ca.name,
                      CORE_LOCAL_ORG_SQL=json.dumps({str(org):[source]}))
    args = dict(connector='postgresql', ip=ip, database='postgres', username='source_reader',
                password=os.environ['QA_SECRET'])
    cfg, encrypted = connection(org,args)
    assert cfg == source and args['password'] not in encrypted
    table = query(org, cfg, encrypted, dict(schema='public',table='sales'))
    totals = transform(table, dict(group='branch',method='sum',metric='amount'))
    assert sorted(totals.column(1).to_pylist())==[350,650]
    try:
        connection(uuid.uuid4(),args)
        raise AssertionError('Unexpected access')
    except Problem as error:
        assert error.status==403
    print('PASS PostgreSQL TLS, read-only user, sealed credential, scoped source, import and aggregation')
PY
