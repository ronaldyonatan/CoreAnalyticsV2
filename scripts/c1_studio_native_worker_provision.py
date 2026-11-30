#!/usr/bin/env python3
"""Provision the local, least-privilege native pipeline worker login.

The generated password is stored only in a private local file. Existing roles
and credentials are never modified. This does not start the worker.
"""
import argparse
import base64
import getpass
import hashlib
import hmac
import os
import secrets
import sys

import psycopg
from psycopg import sql
import c1_studio_final_native_one_pass as preview
import c1_studio_native_complete_one_pass as migration

sys.path.insert(0, str(preview.BACKEND))
from app.services.studio_native_pipeline_worker_main import WORKER_ROLE, FUNCTIONS, check_privileges

PASSWORD_FILE = preview.KEY_DIR / 'native_pipeline_worker_password'


def scram_verifier(password, salt=None):
    salt = salt if salt is not None else secrets.token_bytes(16)
    salted = hashlib.pbkdf2_hmac('sha256', password.encode('ascii'), salt, 4096)
    client = hmac.new(salted, b'Client Key', hashlib.sha256).digest()
    stored = hashlib.sha256(client).digest()
    server = hmac.new(salted, b'Server Key', hashlib.sha256).digest()
    b64 = lambda value: base64.b64encode(value).decode('ascii')
    return f'SCRAM-SHA-256$4096:{b64(salt)}${b64(stored)}:{b64(server)}'


def create_worker(conn, role, password, database=preview.DBNAME):
    """Create only a new role; caller owns the transaction and backup."""
    conn.execute(sql.SQL('CREATE ROLE {} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {}').format(
        sql.Identifier(role), sql.Literal(scram_verifier(password))))
    conn.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(sql.Identifier(database), sql.Identifier(role)))
    conn.execute(sql.SQL('GRANT USAGE ON SCHEMA ca_studio TO {}').format(sql.Identifier(role)))
    for function in FUNCTIONS:
        # Each entry is a module-owned constant, not user input.
        conn.execute(sql.SQL('GRANT EXECUTE ON FUNCTION {} TO {}').format(sql.SQL(function), sql.Identifier(role)))


def check_worker(password):
    with psycopg.connect(host=preview.PGHOST, port=preview.PGPORT, dbname=preview.DBNAME,
                         user=WORKER_ROLE, password=password, connect_timeout=5,
                         application_name='c1_pipeline_worker_provision_check') as conn:
        check_privileges(conn)


def role_exists(conn):
    return preview.scalar(conn, 'SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=%s)', (WORKER_ROLE,))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Create the restricted login if it does not exist')
    args = parser.parse_args()
    admin_password = os.getenv('C1_STUDIO_MAIN_ADMIN_PASSWORD')
    if not admin_password and sys.stdin.isatty():
        admin_password = getpass.getpass('PostgreSQL MAIN administrator password: ')
    if not admin_password:
        preview.halt('MAIN_ADMIN_PASSWORD_REQUIRED')
    with preview.connect('postgres', admin_password) as conn:
        if not (migration.pipeline_runtime_installed(conn) and migration.pipeline_worker_authorization_installed(conn)
                and migration.pipeline_job_read_installed(conn) and migration.pipeline_job_cancel_installed(conn)):
            preview.halt('PIPELINE_WORKER_SCHEMA_REQUIRED')
        exists = role_exists(conn)
    key = preview.key_read(PASSWORD_FILE)
    if exists:
        if key is None:
            preview.halt('WORKER_ROLE_EXISTS_PASSWORD_FILE_MISSING')
        check_worker(key.hex())
        print('PASS_NATIVE_PIPELINE_WORKER_ALREADY_PROVISIONED')
        return
    if not args.apply:
        print('PENDING_NATIVE_PIPELINE_WORKER_PROVISION')
        return
    preview.backup(admin_password)
    if key is None:
        key = secrets.token_bytes(32)
        preview.key_write(key, PASSWORD_FILE)
    with preview.connect('postgres', admin_password, readonly=False) as conn:
        conn.execute("SET LOCAL lock_timeout = '5s'")
        conn.execute('SELECT pg_advisory_xact_lock(1264110)')
        if role_exists(conn):
            preview.halt('WORKER_ROLE_CONCURRENTLY_CREATED')
        create_worker(conn, WORKER_ROLE, key.hex())
    check_worker(key.hex())
    print('PASS_NATIVE_PIPELINE_WORKER_PROVISIONED')


if __name__ == '__main__':
    try:
        main()
    except (preview.Blocked, psycopg.Error, OSError) as exc:
        # Do not print SQL, server details, or credentials.
        print('BLOCKED_NATIVE_PIPELINE_WORKER_PROVISION ' + (str(exc) if isinstance(exc, preview.Blocked) else type(exc).__name__))
        sys.exit(2)
