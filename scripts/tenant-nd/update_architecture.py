"""Add the EA and usage storage on the dedicated instance only. Rollback preserves PT documents."""
import fcntl
import sys
import update_access as release
from update_login import digest

PACKAGE = 'release-94u8q252'
NEW_GATE = '2a06225725e8c5770e9facfe6c5b5e1100490d620cefed494d688c14446e860d'
NEW_UI = '41a324b6601887ea3151cd1123ae78a12182029820da7489b353624dbc2696b8'
MIGRATION = '50a7ab579efa2bff34b4a0664c1e4bb0beb1023ae6f043031f030f2fc57cc93a'
ASSETS = 24

CHECK = """
SET LOCAL ROLE studio_directory;
SELECT count(*) FROM nd.usage_summary WHERE database_bytes>0;
SELECT count(*) FROM nd.usage_opens WHERE false;
RESET ROLE;
SET LOCAL ROLE coreanalytics_app;
SELECT count(*) FROM ca_ea.workspace_member WHERE false;
SELECT count(*) FROM ca_ea.task_file WHERE false;
SELECT count(*) FROM ca_ea.workspace WHERE false;
RESET ROLE;
SELECT count(*) FROM ca_identity.menu WHERE menu_code='ND_EA' AND route_key='ea_project_management' AND is_active;
SELECT count(*) FROM pg_trigger WHERE tgrelid='ca_identity.user_session'::regclass
    AND tgname='nd_keep_audited_session' AND tgenabled='O';
SELECT count(*) FROM nd.installation JOIN public.studio_binding USING(tenant) WHERE active;
"""

def schema(server, mode):
    sql=server.SERVICE.sql
    ddl=release.STAGE/'architecture.sql'
    server.require(server.SERVICE.project=='ca-nd' and server.SERVICE.pg=='ca-nd-postgres-db-1'
                   and digest(ddl)==MIGRATION,'Dedicated PT migration mismatch')
    installed=sql("SELECT coalesce(obj_description(to_regclass('ca_ea.workspace'),'pg_class'),'');")
    marker='nd-ea-'+MIGRATION
    if installed:
        server.require(installed==marker,'Different PT release, inspect before continuing')
    else:
        server.require(mode in ('--check','--apply'),'EA migration missing')
    # No data import, DDL on native, user grants, queue or external connectors.
    def run(commit):
        action='BEGIN READ ONLY;' if installed else (
            'BEGIN;\n'+ddl.read_text()+f"\nCOMMENT ON TABLE ca_ea.workspace IS '{marker}';")
        result=sql(action+CHECK+('COMMIT;' if commit else 'ROLLBACK;'))
        server.require(result.splitlines()==['1','0','0','0','0','1','1','1'],'EA or usage probe failed')
    run(False)
    if mode=='--apply' and not installed:
        run(True)
        print('PASS dedicated PT migration committed, no group assignments')
    elif installed:
        print('PASS EA database, usage and isolation checks (read only)')
    else:
        print('PASS dedicated PT migration rehearsal, rolled back')

if __name__=='__main__':
    with open('/run/lock/coreanalytics-131.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        release.deploy(sys.argv[1],sys.modules[__name__])
