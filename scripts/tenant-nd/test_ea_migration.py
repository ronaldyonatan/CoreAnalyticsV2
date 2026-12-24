"""Run the PT release checks on a disposable PostgreSQL server with no network or mounted data."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4
import subprocess

import update_architecture as ea
import update_access as access
from runtime import PG, require

bundle=Path('.release-backups/tenant-nd')/ea.PACKAGE
script=(bundle/'structure.sql').read_text().replace('__PREVIEW__','aa'*32)
script+='\n'+(bundle/'directory.sql').read_text()
tenant=uuid4()
script+=f"""
INSERT INTO public.studio_binding VALUES(1,'{tenant}');
INSERT INTO nd.installation(tenant,slot,source_admin) VALUES ('{tenant}','{uuid4()}','{uuid4()}');
"""
def capture(query):
    global script
    if query.startswith('SELECT coalesce'):
        return '' if not installed else 'nd-ea-'+ea.MIGRATION
    script+='\n'+query+'\n'
    return '1\n0\n0\n0\n0\n1\n1\n1'

fake=SimpleNamespace(SERVICE=SimpleNamespace(sql=capture,project='ca-nd',pg='ca-nd-postgres-db-1'),require=require)
with patch.object(access,'STAGE',bundle):
    installed=False
    ea.schema(fake,'--check')
    script+="SELECT to_regclass('ca_ea.workspace') IS NULL;\n"
    ea.schema(fake,'--apply')
    installed=True
    ea.schema(fake,'--verify')
    ea.schema(fake,'--rollback')
script+="SELECT count(*) FROM nd.team; SELECT count(*) FROM ca_ea.workspace;"
cmd=['docker','--context','desktop-linux','run','--rm','-i','--network','none','--pull','never',
     '--platform','linux/amd64','--user','postgres','--entrypoint','sh',PG,'-ec',
     """export PGDATA=/tmp/pgtrial
initdb -A trust -U postgres >/dev/null
pg_ctl -o "-c listen_addresses='' -k /tmp" -w start >/dev/null
psql -U postgres -h /tmp -d postgres -XAtq -v ON_ERROR_STOP=1
pg_ctl -m fast -w stop >/dev/null"""]
result=subprocess.run(cmd,input=script,text=True,stdout=subprocess.PIPE,timeout=120,check=True)
values=result.stdout.strip().splitlines()
checks=['1','0','0','0','0','1','1','1']
assert values[-43:]==checks+['t']+checks*4+['0','0'],values[-43:]
print('PASS offline PostgreSQL migration, rehearsal, empty EA, independent dashboard views and rollback preserving data')
