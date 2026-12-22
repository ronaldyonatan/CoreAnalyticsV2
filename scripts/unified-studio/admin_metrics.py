"""Aggregate local Studio metadata in the host agent. Never expose Docker to the API."""
import base64
import json
import logging
import re
import time
from uuid import UUID

from local import check_local, docker, sql
import reader_pool
import shared
import worker_pool
from scheduler_setup import SCHEDULER


def activity(slot, tenant, deployment):
    # The registry and the database must agree before attributing any counters.
    query = f"""
    BEGIN READ ONLY;
    SET LOCAL statement_timeout='5s';
    SELECT json_build_object(
        'database', pg_database_size(current_database()),
        'jobs', count(*) FILTER (WHERE submitted_at >= now()-interval '24 hours'),
        'failed', count(*) FILTER (WHERE submitted_at >= now()-interval '24 hours' AND run_status='FAILED'),
        'quotaBlocked', count(*) FILTER (WHERE submitted_at >= now()-interval '24 hours' AND error_code='STORAGE_QUOTA'),
        'running', count(*) FILTER (WHERE run_status='RUNNING'),
        'queued', count(*) FILTER (WHERE run_status='QUEUED'),
        'lastJob', max(submitted_at))
    FROM ca_studio.job_run
    HAVING EXISTS (SELECT FROM public.studio_binding WHERE singleton=1 AND tenant='{tenant}');
    COMMIT;"""
    if deployment == 'shared':
        result = shared.psql(query, 'studio_'+slot.hex)
    else:
        result = docker('exec','-i','unified'+slot.hex+'-postgres-db-1','psql','-XqAt',
                        '-v','ON_ERROR_STOP=1','-U','postgres','-d','coreanalytics',data=query.encode())
    if not result:
        raise RuntimeError('Unexpected Studio binding')
    return json.loads(result)


def storage(batch, volumes, usage):
    # One read-only du per batch. Missing volumes must not be created or treated as empty.
    args = ['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL',
            '--cap-add=DAC_READ_SEARCH','--security-opt=no-new-privileges','--entrypoint=du']
    paths = {}
    for slot in batch:
        for kind in ('parquet','audit'):
            volume = 'unified'+slot.hex+'_'+kind
            if volume in volumes:
                mount = '/v'+str(len(paths))
                args.extend(['--mount',f'type=volume,source={volume},target={mount},readonly,volume-nocopy'])
                paths[mount] = (slot,kind)
    if paths:
        for line in docker(*args,'postgres:16','-sk',*paths).splitlines():
            size, mount = line.split()
            slot, kind = paths[mount]
            usage[str(slot)][kind] = int(size)*1024


def resources(slots):
    names = set(docker('ps','--format','{{.Names}}').splitlines())
    services = {shared.PG:'PostgreSQL',shared.API:'API',SCHEDULER:'Scheduler'}
    for slot in slots:
        services[reader_pool.PREFIX+slot.hex] = 'Reader'
        for kind in worker_pool.LIMITS:
            services[worker_pool.PREFIX+slot.hex+'-'+kind] = 'Worker'
    live = sorted(names.intersection(services))
    result = dict(workers=sum(services[n]=='Worker' for n in live),
                  readers=sum(services[n]=='Reader' for n in live),
                  workerLimit=sum(worker_pool.LIMITS.values()),readerLimit=reader_pool.LIMIT,
                  services={})
    if not live:
        return result
    for line in docker('stats','--no-stream','--format','{{.Name}} {{.CPUPerc}} {{.MemUsage}}',*live).splitlines():
        name, cpu, ram, *_ = line.split()
        size, unit = re.fullmatch(r'([\d.]+)([KMGT]?i?B)',ram).groups()
        power = ['B','KiB','MiB','GiB','TiB'].index(unit)
        item = result['services'].setdefault(services[name],dict(cpu=0,ram=0))
        item['cpu'] += float(cpu.rstrip('%'))
        item['ram'] += round(float(size)*1024**power)
    return result


def collect():
    check_local()
    rows = sql("""SELECT slot,tenant,deployment FROM ca_saas.studio_instance
                  WHERE state='ready' AND tenant IS NOT NULL ORDER BY slot""")
    usage = {}
    slots = []
    shared_slots = []
    for row in rows.splitlines():
        slot, tenant, mode = row.split('|')
        slot, tenant = UUID(slot), UUID(tenant)
        try:
            usage[str(slot)] = dict(tenant=str(tenant), **activity(slot,tenant,mode))
            slots.append(slot)
            if mode == 'shared':
                shared_slots.append(slot)
        except Exception:
            logging.warning('Studio activity unavailable for %s',slot)
    volumes = set(docker('volume','ls','-q').splitlines())
    for i in range(0,len(slots),12):
        try:
            storage(slots[i:i+12],volumes,usage)
        except Exception:
            logging.warning('Studio volume stats unavailable for batch %d',i)
    try:
        stats = resources(shared_slots)
    except Exception:
        logging.warning('Studio resource stats unavailable')
        stats = None
    payload = base64.b64encode(json.dumps(dict(usage=usage,resources=stats)).encode()).decode()
    sql(f"""INSERT INTO ca_saas.platform_metrics(sample)
        VALUES(convert_from(decode('{payload}','base64'),'UTF8')::jsonb)
        ON CONFLICT(singleton) DO UPDATE SET sampled_at=now(),sample=excluded.sample""")
    return len(usage)


def serve():
    while True:
        try:
            collect()
        except Exception:
            logging.warning('SaaS metrics refresh unavailable')
        time.sleep(60)


if __name__ == '__main__':
    print('Measured Studio databases:',collect())
