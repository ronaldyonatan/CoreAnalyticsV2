"""Local cutover for an empty dedicated catalog only. Keep old DB and volumes."""
import argparse
from uuid import UUID

from local import STATE, build, check_local, docker, sql
from shared import API, PG, write, scheduler


def check_empty(project):
    # Inspect actual tables rather than approximate pg_stat row counts.
    occupied = docker('exec','-i',project+'-postgres-db-1','psql','-XqAt','-v','ON_ERROR_STOP=1',
        '-U','postgres','-d','coreanalytics',data=br"""
SELECT format('SELECT %L WHERE EXISTS (SELECT 1 FROM %I.%I);',schemaname||'.'||tablename,schemaname,tablename)
FROM pg_tables WHERE schemaname IN ('ca_identity','ca_studio','ca_studio_preview','public')
AND (schemaname,tablename) NOT IN (('ca_identity','menu'),('ca_studio_preview','signing_secret'),
  ('ca_studio','historical_validation_worker_health'),('public','studio_binding'))\gexec
""")
    if occupied:
        raise RuntimeError('Existing catalog retained')
    if docker('exec',project+'-studio-worker-1','find','/var/lib/coreanalytics/parquet','-type','f','-print','-quit'):
        raise RuntimeError('Existing Parquet retained')


def move(slot):
    check_local()
    project='unified'+slot.hex
    manifest=STATE/project/'compose.json'
    archive=STATE/project/'compose.dedicated.json'
    def compose(*args):
        docker('compose','-p',project,'-f',str(archive),*args)
    guard=f"slot='{slot}' AND deployment='dedicated' AND state='ready' AND tenant IS NOT NULL"
    if archive.exists() or not sql(f'SELECT slot FROM ca_saas.studio_instance WHERE {guard}'):
        raise RuntimeError('Expected existing dedicated instance')
    check_empty(project)
    write(archive,manifest.read_text())
    if not sql(f"""UPDATE ca_saas.studio_instance SET state='building',next_attempt='infinity'
        WHERE {guard} RETURNING tenant"""):
        raise RuntimeError('Instance changed')
    try:
        compose('stop','voice-auth','studio-scheduler')
        check_empty(project)
        compose('stop','postgres-db','studio-worker','parquet-reader','historical-validation-worker',
                'dataset-health-worker','dataset-health-reader')
        sql(f"UPDATE ca_saas.studio_instance SET deployment='shared' WHERE slot='{slot}'")
        build(slot)
        sql(f"UPDATE ca_saas.studio_instance SET state='ready',next_attempt=now() WHERE slot='{slot}'")
    except (Exception,SystemExit):
        for service in (API,PG):
            docker('network','disconnect',project+'_private',service,check=False)
        write(manifest,archive.read_text())
        compose('up','-d','--pull','never')
        sql(f"""UPDATE ca_saas.studio_instance SET deployment='dedicated',state='ready',next_attempt=now()
            WHERE slot='{slot}'""")
        raise
    scheduler.sync()


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('slot',type=UUID)
    move(parser.parse_args().slot)
