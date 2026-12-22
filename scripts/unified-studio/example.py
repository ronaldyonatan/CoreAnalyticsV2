"""Optional read-only source for one already provisioned local Studio."""
import argparse
import ipaddress
import json
import os
import secrets
import time
import uuid

from local import STATE, build, docker, prepare, sql


def example(slot):
    prepare()
    if not sql(f"SELECT tenant FROM ca_saas.studio_instance WHERE slot='{slot}' AND tenant IS NOT NULL"):
        raise SystemExit('Select an assigned local instance')
    path = STATE / ('unified' + slot.hex)
    network = path.name + '_private'
    if docker('network', 'inspect', '--format', '{{.Internal}}', network) != 'true':
        raise SystemExit('Internal network required')
    name = path.name + '-example'
    password_file = path / 'example.key'
    if not password_file.exists():
        password_file.write_text(secrets.token_hex(24))
    password = password_file.read_text()
    if len(password) != 48 or any(c not in '0123456789abcdef' for c in password):
        raise SystemExit('Invalid example configuration')
    if not docker('ps','-aq','--filter','name=^/'+name+'$'):
        os.environ['POSTGRES_PASSWORD'] = secrets.token_hex(32)
        try:
            docker('run','--pull=never','-d','--name',name,'--network',network,
                   '--restart','unless-stopped','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=example',
                   'postgres:16','-c','shared_buffers=16MB')
        finally:
            del os.environ['POSTGRES_PASSWORD']
    info = json.loads(docker('inspect', name))[0]
    if (info['Config']['Image'] != 'postgres:16' or set(info['NetworkSettings']['Networks']) != {network}
            or info['HostConfig']['PortBindings']):
        raise SystemExit('Unexpected example container')
    address = str(ipaddress.IPv4Address(info['NetworkSettings']['Networks'][network]['IPAddress']))
    for _ in range(40):
        if docker('exec',name,'pg_isready','-h','127.0.0.1','-U','postgres','-d','example',check=False).endswith('accepting connections'):
            break
        time.sleep(1)
    else:
        raise SystemExit('Example database unavailable')
    docker('exec','-i',name,'psql','-Xq','-v','ON_ERROR_STOP=1','-U','postgres','-d','example',data=f"""
    BEGIN;
    DO $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='example_reader') THEN
        CREATE ROLE example_reader LOGIN PASSWORD '{password}';
      END IF;
    END $$;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    CREATE TABLE IF NOT EXISTS public.sales(id integer PRIMARY KEY,branch text,sale_date date,amount integer);
    INSERT INTO public.sales VALUES(1,'Jakarta',current_date-2,250),(2,'Jakarta',current_date-1,350),
      (3,'Surabaya',current_date,400) ON CONFLICT DO NOTHING;
    GRANT SELECT ON public.sales TO example_reader;
    COMMIT;
    """.encode())
    sources = path / 'sources.txt'
    entries = sources.read_text().splitlines() if sources.exists() else []
    if address not in entries:
        sources.write_text('\n'.join([*entries,address])+'\n')
    build(slot)
    print(f'PostgreSQL · {address}:5432 · example · public.sales · example_reader')
    print('Local password file', password_file)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('slot',type=uuid.UUID)
    example(parser.parse_args().slot)
