#!/usr/bin/env python3
"""Provision a CLEAN, isolated C1 migration database from schema-only ca_identity.

This intentionally does NOT import BEAM data or copy the old test database.
It never drops or overwrites a database; all changes are limited to a fixed NEW
DB after interactive confirmation. It does not modify source C1/production.
"""
from __future__ import annotations
import argparse
from getpass import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SOURCE = 'coreanalytics_c1_test'
TARGET = 'coreanalytics_c1_migration_test'
SCHEMA = 'ca_identity'
EXPECTED_TABLES = ('user_account','user_session','user_group','user_group_member',
                   'group_menu_access','menu','activity_event')
CONTAINER = 'postgres-db'


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def run_docker_dump(password, destination):
    # Pass password over stdin (not shell arguments, Docker env or disk).
    sql = ('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_dump -h 127.0.0.1 -p 5432 -U postgres '
           f'-d {SOURCE} --schema-only --schema={SCHEMA} '
           '--no-owner --no-acl --format=custom')
    with destination.open('wb') as out:
        proc = subprocess.run(['docker','exec','-i',CONTAINER,'sh','-c',sql],
                              input=(password+'\n').encode(), stdout=out,
                              stderr=subprocess.PIPE, timeout=80)
    check(proc.returncode == 0 and destination.stat().st_size > 100,
          'schema_dump_failed_check_docker_postgres_and_credentials')


def run_docker_restore(password, archive):
    sql = ('IFS= read -r PGPASSWORD; export PGPASSWORD; '
           'exec pg_restore -h 127.0.0.1 -p 5432 -U postgres '
           f'-d {TARGET} --single-transaction --exit-on-error '
           '--no-owner --no-acl')
    proc = subprocess.Popen(['docker','exec','-i',CONTAINER,'sh','-c',sql],
                            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    try:
        assert proc.stdin is not None
        proc.stdin.write((password+'\n').encode())
        with archive.open('rb') as stream:
            while chunk := stream.read(1024 * 512):
                proc.stdin.write(chunk)
        proc.stdin.close()
        assert proc.stdout is not None and proc.stderr is not None
        stdout = proc.stdout.read()
        stderr = proc.stderr.read()
        proc.wait(timeout=120)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    check(proc.returncode == 0,
          'schema_restore_failed_target_may_exist_but_no_data_imported')


def fingerprint(conn):
    tables = conn.execute('''SELECT table_name FROM information_schema.tables
        WHERE table_schema=%s AND table_type='BASE TABLE'
        ORDER BY table_name''',(SCHEMA,)).fetchall()
    names = [r['table_name'] for r in tables]
    check(set(EXPECTED_TABLES).issubset(set(names)), 'source_schema_missing_required_tables')
    cols = list(conn.execute('''SELECT table_name,column_name,ordinal_position,data_type,
             udt_name,is_nullable,column_default
             FROM information_schema.columns WHERE table_schema=%s
             ORDER BY table_name,ordinal_position''',(SCHEMA,)).fetchall())
    # Source and target may encode defaults the same way; compare column order,
    # data type and nullability, but don't rely on literal default formatting.
    column_shape = [(r['table_name'],r['column_name'],r['ordinal_position'],
                     r['data_type'],r['udt_name'],r['is_nullable']) for r in cols]
    constraints = list(conn.execute('''SELECT rel.relname AS table_name,
         con.conname AS constraint_name, con.contype AS constraint_type,
         pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con JOIN pg_class rel ON rel.oid=con.conrelid
         JOIN pg_namespace n ON n.oid=rel.relnamespace WHERE n.nspname=%s
         ORDER BY rel.relname,con.conname''',(SCHEMA,)).fetchall())
    triggers = list(conn.execute('''SELECT c.relname AS table_name, t.tgname AS trigger_name,
          pg_get_triggerdef(t.oid) AS definition
          FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname=%s AND NOT t.tgisinternal
          ORDER BY c.relname,t.tgname''',(SCHEMA,)).fetchall())
    functions = list(conn.execute('''SELECT p.proname AS function_name,
          pg_get_function_identity_arguments(p.oid) AS arguments
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname=%s ORDER BY p.proname,arguments''',(SCHEMA,)).fetchall())
    return dict(tables=names,columns=column_shape,
                constraints=[tuple(r.values()) for r in constraints],
                triggers=[tuple(r.values()) for r in triggers],
                functions=[tuple(r.values()) for r in functions])


def empty_and_safe(conn, src_fingerprint):
    now = fingerprint(conn)
    for key in ('tables','columns','constraints','triggers','functions'):
        check(now[key] == src_fingerprint[key], 'schema_fingerprint_mismatch_'+key)
    counts = {}
    for table in now['tables']:
        # Identifiers originate from pg_catalog, not from untrusted user input.
        check(table.replace('_','').isalnum(), 'unexpected_table_identifier')
        counts[table] = conn.execute('SELECT count(*) AS n FROM ca_identity."'+table+'"').fetchone()['n']
        check(counts[table] == 0, 'target_not_empty_'+table)
    return counts, now


def main():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--inspect',action='store_true',help='Read-only inventory, no new DB')
    mode.add_argument('--create-clean-test',action='store_true',help='Create empty schema-only staging DB')
    p.add_argument('--pg-host',default='127.0.0.1')
    p.add_argument('--pg-port',type=int,default=5433)
    p.add_argument('--pg-user',default='postgres')
    args=p.parse_args()
    created=False
    try:
        check(args.pg_host=='127.0.0.1' and args.pg_port==5433 and args.pg_user=='postgres',
              'local_postgres_test_only')
        import psycopg
        from psycopg.rows import dict_row
        password=getpass('PostgreSQL local TEST administrator password: ')
        conn_kw=dict(host=args.pg_host,port=args.pg_port,user=args.pg_user,
                     password=password,connect_timeout=8,row_factory=dict_row,
                     options='-c statement_timeout=20000 -c lock_timeout=5000')
        with psycopg.connect(dbname=SOURCE,**conn_kw) as src:
            src.execute('SET TRANSACTION READ ONLY')
            check(src.execute('SELECT current_database() AS name').fetchone()['name']==SOURCE,
                  'source_database_identity_mismatch')
            source_fingerprint=fingerprint(src)
        # This checks the fixed database name in the same server, without touching it.
        with psycopg.connect(dbname='postgres',autocommit=True,**conn_kw) as admin:
            target_exists = admin.execute('SELECT 1 FROM pg_database WHERE datname=%s',
                                          (TARGET,)).fetchone() is not None
            print(json.dumps({'status':'PASS_CLEAN_STAGING_PRECHECK',
                   'source_database':SOURCE,'target_database':TARGET,
                   'target_already_exists':target_exists,
                   'source_tables':len(source_fingerprint['tables']),
                   'source_constraints':len(source_fingerprint['constraints']),
                   'source_triggers':len(source_fingerprint['triggers']),
                   'source_functions':len(source_fingerprint['functions']),
                   'read_only':True},indent=2))
            if args.inspect:
                return 0
            check(not target_exists,'target_database_already_exists_refuse_overwrite')
            check(subprocess.run(['docker','info'],capture_output=True,timeout=12).returncode==0,
                  'docker_unavailable')
            with tempfile.TemporaryDirectory(prefix='ca_c1_schema_') as tmp:
                os.chmod(tmp,0o700)
                archive=Path(tmp)/'identity_schema.dump'
                print('STEP 1/4: dump ca_identity SCHEMA ONLY from C1 test; no fixture data')
                run_docker_dump(password,archive)
                confirm='CREATE EMPTY '+TARGET
                typed=input('Type exactly '+repr(confirm)+' to create a NEW test DB: ').strip()
                check(typed==confirm,'not_authorized_no_database_created')
                # Hard-coded, strictly checked name: no dynamic identifier interpolation.
                admin.execute('CREATE DATABASE "'+TARGET+'" TEMPLATE template0')
                created=True
                print('STEP 2/4: restore schema only into fresh staging database')
                run_docker_restore(password,archive)
        print('STEP 3/4: independently verify schema and empty identity tables')
        with psycopg.connect(dbname=TARGET,**conn_kw) as target:
            target.execute('SET TRANSACTION READ ONLY')
            counts,verified=empty_and_safe(target,source_fingerprint)
        print('STEP 4/4: final status; BEAM data has NOT been imported')
        print(json.dumps({'status':'PASS_C1_CLEAN_STAGING_SCHEMA_READY',
              'database':TARGET,'source_test_database_unchanged':True,
              'schema_matches_source':True,'all_identity_tables_empty':True,
              'table_counts':counts,'imported_users':0,'imported_groups':0,
              'imported_menus':0,'imported_memberships':0,'imported_grants':0,
              'production_modified':False,'beam_modified':False,
              'cutover_allowed':False},indent=2))
        return 0
    except BaseException as exc:
        print(json.dumps({'status':'STOP_REVIEW_REQUIRED' if created else 'FAILED_CLOSED',
             'error_type':type(exc).__name__,'reason':str(exc) if isinstance(exc,RuntimeError) else 'detail_suppressed',
             'new_database_may_exist':created,'no_beam_import_attempted':True,
             'no_automatic_drop':True},indent=2))
        return 1

if __name__=='__main__':
    sys.exit(main())
