"""Explicit local PostgreSQL scheduler poller. Never runs within Flask."""
import argparse
import os
import signal
import sys
import time
from app.services.core_pg_pool import connect as pg_connect

from app.services.studio_native_pipeline_worker_main import configuration,check_privileges


def tick(connect):
    with connect() as conn:
        row=conn.execute('SELECT ca_studio.c1_native_schedule_tick()').fetchone()
    event=row[0] if row else None
    if not isinstance(event,dict) or type(event.get('has_event')) is not bool:
        raise RuntimeError('SCHEDULER_RESPONSE_INVALID')
    return event


def preflight(connect):
    with connect() as conn:
        check_privileges(conn)
        row=conn.execute("SELECT has_function_privilege(current_user,'ca_studio.c1_native_schedule_tick()','EXECUTE')").fetchone()
        if not row or row[0] is not True:
            raise RuntimeError('SCHEDULER_WORKER_GRANT_MISSING')
        for table in ('scheduler_state','schedule_dispatch'):
            row=conn.execute('''SELECT has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                                WHERE n.nspname='ca_studio' AND c.relname=%s''',(table,)).fetchone()
            if not row or row[0]:
                raise RuntimeError('SCHEDULER_WORKER_TABLE_PRIVILEGE_INVALID')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode',choices=('check','once','serve'))
    parser.add_argument('--poll-seconds',type=int,default=15)
    args=parser.parse_args()
    if not 5<=args.poll_seconds<=3600:parser.error('--poll-seconds must be between 5 and 3600')
    if os.getenv('C1_SCHEDULER_ENABLED')!='YES_LOCAL_ONLY':
        raise RuntimeError('SCHEDULER_NATIVE_DISABLED')
    options,_=configuration(os.environ)
    connect=lambda:pg_connect(**options)
    preflight(connect)
    if args.mode=='check':
        print('PASS_NATIVE_SCHEDULER_WORKER_PREFLIGHT',flush=True);return 0
    stopped=False
    def stop(*_):
        nonlocal stopped
        stopped=True
    signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
    print('NATIVE_SCHEDULER_START',flush=True)
    while not stopped:
        try:
            for _ in range(50):
                event=tick(connect)
                if not event['has_event']:break
                result=event.get('result')
                if result not in ('QUEUED','ACCESS_REVOKED','INVALID_SCHEDULE','SKIPPED_BUSY'):result='UNKNOWN'
                print('NATIVE_SCHEDULER_'+result,flush=True)
        except Exception:
            print('NATIVE_SCHEDULER_TICK_FAILED',file=sys.stderr,flush=True)
            if args.mode=='once':return 1
        if args.mode=='once':return 0
        for _ in range(args.poll_seconds*10):
            if stopped:break
            time.sleep(.1)
    return 0


if __name__=='__main__':
    sys.exit(main())
