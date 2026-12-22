"""Check both API routing and PostgreSQL enforcement between two local QA tenants."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
import sys
from uuid import UUID

from local import HERE, check_local, docker, sql
from shared import API, psql, scheduler

helpers = runpy.run_path(str(HERE / 'check-isolation.py'))
check = helpers['check']


def identify(path):
    scope = helpers['login'](path)
    actor = UUID(scope[0].actor)
    slot = sql(f"""SELECT i.slot FROM ca_saas.studio_instance i
        JOIN ca_saas.membership m ON m.org_id=i.tenant
        JOIN ca_saas.account a ON m.account_id=a.id
        WHERE m.account_id='{actor}' AND m.role='Owner' AND i.state='ready'
          AND i.deployment='shared' AND a.email LIKE '%@example.org'""")
    return scope, UUID(slot).hex


def verify(first,second):
    check_local()
    a,sa = identify(first)
    b,sb = identify(second)
    assert a[1]!=b[1] and sa!=sb
    profiles = scheduler.sync()
    assert sa in profiles and sb in profiles
    for slot,other in [(sa,sb),(sb,sa)]:
        project='unified'+slot
        assert set(docker('ps','--filter','label=com.docker.compose.project='+project,
            '--filter','label=com.docker.compose.oneoff=False','--format',
            '{{.Label "com.docker.compose.service"}}').splitlines())==set()
        assert psql(f"""SELECT count(*) FROM pg_roles
                   WHERE rolname IN ('app_{slot}','worker_{slot}','directory_{slot}','scheduler_{slot}')
                     AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole
                     AND has_database_privilege(oid,'studio_{slot}','CONNECT')
                     AND NOT has_database_privilege(oid,'studio_{other}','CONNECT')""")=='4'
        # Verify with the real role, password and TLS trust chain as well.
        docker('exec','-i',API,'python','-',slot,other,data=b"""
from pathlib import Path
import sys,psycopg,json
slot,other=sys.argv[1:]
profile=json.loads((Path('/run/slots')/slot/'api.json').read_text())
params=dict(user='app_'+slot,host='postgres-db',password=profile['CORE_IDENTITY_PG_PASSWORD'],
    sslmode='verify-full',sslrootcert='/run/studio/pg-ca.crt',connect_timeout=4)
with psycopg.connect(dbname='studio_'+slot,**params) as conn:
    assert conn.execute('select current_database(),session_user').fetchone()==('studio_'+slot,'app_'+slot)
try:
    psycopg.connect(dbname='studio_'+other,**params).close()
except psycopg.OperationalError as exc:
    assert 'permission denied for database' in str(exc)
else:
    raise AssertionError('Cross-tenant login')
""")
    route = 'native-connections/stored-datasets'
    rows = check(a,route)
    assert rows and not check(b,route)
    preview = route+'/'+str(UUID(rows[0]['dataset_id']))+'/preview'
    def request(i):
        scope,other = (a,b) if i%2==0 else (b,a)
        ids = [r['dataset_id'] for r in check(scope,route)]
        assert ids == ([r['dataset_id'] for r in rows] if scope==a else [])
        check(scope,route,403,slug=other[1])
        check(scope,preview,200 if scope==a else 403)
    with ThreadPoolExecutor(6) as executor:
        list(executor.map(request,range(12)))
    assert psql(f"""SELECT count(*) FROM pg_stat_activity WHERE datname IN ('studio_{sa}','studio_{sb}')
        AND usename LIKE 'app_%' AND datname <> 'studio_'||substr(usename,5)""")=='0'
    print('PASS two databases, eight roles, TLS, cross-database denial, 36 concurrent API checks')


if __name__=='__main__':
    verify(Path(sys.argv[1]), Path(sys.argv[2]))
