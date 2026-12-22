"""Reader allocation in the Mac agent. Only ready shared registrations may start a reader."""
import json
import logging
import os
import re
import stat
import time
from uuid import UUID

from local import HERE, ROOT, STATE, docker, sql

DEMAND = STATE/'shared'/'reader-demand'
PREFIX = 'ca-local-reader-'
LABEL = 'local.coreanalytics.reader'
LIMIT = 4
IDLE = 90
SERVICE = 'studio-reader'


def configure(project,slot,tenant):
    services=project['services']
    reader=services.pop('parquet-reader')
    health=services.pop('dataset-health-reader')
    # Keep the chart-enabled image. Duplicate inspection and Analyze also
    # require a writable lock directory in this organization's audit volume.
    reader.update(profiles=['read'],restart='no',labels={LABEL:slot.hex},
                  entrypoint=['python3','/opt/reader/pooled_reader.py'],command=[])
    reader['environment'].update(CA_SHARED_SLOT=slot.hex,CA_READER_TENANT=str(tenant))
    reader['volumes']=[m for m in reader['volumes'] if not m.startswith('audit:')]
    reader['volumes']+=[m for m in health['volumes'] if m.startswith('audit:') or ':/opt/reader/' in m]
    reader['volumes'].append(str(HERE/'pooled_reader.py')+':/opt/reader/pooled_reader.py:ro')
    services[SERVICE]=reader
    # All services are now on demand. Give the resources stable names even
    # before the first Compose run, and never let Compose remove their contents.
    project['volumes']={kind:{'external':True,'name':'unified'+slot.hex+'_'+kind} for kind in ('parquet','audit')}
    project['networks']['private']={'external':True,'name':'unified'+slot.hex+'_private'}


def resources(slot):
    project='unified'+slot.hex
    network=project+'_private'
    if not docker('network','ls','-q','--filter','name=^'+network+'$'):
        docker('network','create','--internal',network)
    if docker('network','inspect','--format','{{.Internal}}',network)!='true':
        raise RuntimeError('Expected private reader network')
    for kind in ('parquet','audit'):
        docker('volume','create',project+'_'+kind)


def command(slot,tenant,manifest,check=False):
    project='unified'+slot.hex
    config=json.loads(manifest.read_text())
    svc=config['services'][SERVICE]
    env=svc['environment']
    if (svc['profiles']!=['read'] or env['CA_SHARED_SLOT']!=slot.hex or
        env['CA_READER_TENANT']!=str(tenant) or svc['networks']!=['private'] or
        'parquet:/var/lib/coreanalytics/parquet:ro' not in svc['volumes'] or
        config['networks']['private']['name']!=project+'_private' or
        any(config['volumes'][k]['name']!=project+'_'+k for k in ('parquet','audit'))):
        raise RuntimeError('Invalid reader assignment')
    args=['compose','-p',project,'-f',str(manifest),'run','--rm','-T','--no-deps','--pull','never']
    return args+([SERVICE,'--check'] if check else ['-d','--name',PREFIX+slot.hex,SERVICE])


def verify(slot,tenant,manifest):
    if 'READER_CHECK_OK' not in docker(*command(slot,tenant,manifest,check=True)):
        raise RuntimeError('Reader check failed')


def enable(env):
    env.pop('STUDIO_PARQUET_READER_URL',None)
    env.pop('STUDIO_HEALTH_READER_URL',None)
    env['CA_READER_POOL']='YES_LOCAL_ONLY'


def adopt(slot,tenant):
    from shared import SLOTS,write
    project='unified'+slot.hex
    manifest=STATE/project/'compose.json'
    config=json.loads(manifest.read_text())
    profile=SLOTS/slot.hex/'api.json'
    env=json.loads(profile.read_text())
    if SERVICE not in config['services']:
        configure(config,slot,tenant)
        staged=manifest.with_name('reader-stage.json')
        write(staged,json.dumps(config))
        verify(slot,tenant,staged)
        # Keep old containers stopped as a local rollback option.
        docker('compose','-p',project,'-f',str(manifest),'stop','parquet-reader','dataset-health-reader')
        staged.replace(manifest)
    if not env.get('CA_READER_POOL'):
        enable(env)
        write(profile,json.dumps(env))


def active():
    return {UUID(k).hex:UUID(t) for k,t in (row.split('|') for row in sql("""
        SELECT i.slot,i.tenant FROM ca_saas.studio_instance i
        JOIN ca_saas.organization o ON o.id=i.tenant
        WHERE i.deployment='shared' AND i.state='ready'""").splitlines())}


def running():
    names=docker('ps','--filter','label='+LABEL,'--format','{{.Names}}').splitlines()
    return {n[len(PREFIX):] for n in names if re.fullmatch(PREFIX+'[a-f0-9]{32}',n)}


def signals(folder,now):
    timestamps={}
    busy=set()
    with os.scandir(folder) as files:
        for entry in files:
            if not re.fullmatch('[a-f0-9]{32}(?:[.][a-f0-9]{32})?',entry.name):
                continue
            try:
                info=entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            if '.' in entry.name:
                if now-info.st_mtime<80:
                    busy.add(entry.name[:32])
            else:
                timestamps[entry.name]=info.st_mtime
    return timestamps,busy


class Manager:
    def __init__(self,folder,registry=active,inventory=running):
        self.folder,self.registry,self.inventory=folder,registry,inventory
        self.live=set()
        self.refresh=0
        self.retry={}

    def start(self,key,tenant):
        manifest=STATE/('unified'+key)/'compose.json'
        docker(*command(UUID(key),tenant,manifest))
        self.live.add(key)
        logging.info('Reader ready %s',key[:8])

    def stop(self,key):
        docker('stop','-t','75',PREFIX+key,check=False)
        self.live.discard(key)

    def step(self):
        now=time.time()
        stamps,busy=signals(self.folder,now)
        # Reconcile after an agent restart or a reader exit. Only outstanding
        # requests may launch a container, never an old last-use timestamp.
        pending={k for k in busy if k in stamps and self.retry.get(k,0)<=now}
        if now>=self.refresh or pending-self.live:
            self.live=self.inventory()
            self.refresh=now+6
        stale={k for k in self.live-busy if now-stamps.get(k,0)>=IDLE}
        for key in stale:
            self.stop(key)
        waiting=pending-self.live
        if not waiting:
            return
        allowed=self.registry()
        for key in sorted(waiting,key=stamps.get):
            self.retry[key]=now+2
            if key not in allowed:
                continue
            if len(self.live)>=LIMIT:
                free=self.live-busy
                if not free:
                    return
                victim=min(free,key=lambda k:stamps.get(k,0))
                if victim in signals(self.folder,time.time())[1]:
                    continue
                self.stop(victim)
            try:
                self.start(key,allowed[key])
            except Exception as exc:
                logging.warning('Reader unavailable %s %s',key[:8],type(exc).__name__)


def serve():
    manager=Manager(DEMAND)
    while True:
        try:
            if (ROOT/'.env.native-mode').read_text().strip()!='STUDIO_COMPOSE_TARGET=1':
                raise RuntimeError('Local mode disabled')
            manager.step()
            time.sleep(.25)
        except Exception as exc:
            logging.warning('Reader pool waiting (%s)',type(exc).__name__)
            time.sleep(5)
