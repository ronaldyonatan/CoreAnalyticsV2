"""Read-only connection pilot for the imported postgres dev / itemgroup binding."""
import argparse
import getpass
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import stat
import sys
import tempfile

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import psycopg
from psycopg import sql

import c1_studio_final_native_one_pass as main_db


def source_binding(conn):
    rows = conn.execute("""
        SELECT m.connection_id,b.dataset_id,m.server_host,m.server_port,m.database_name,
               m.login_username,m.credential_state,m.is_active,b.source_schema,b.source_name
        FROM ca_studio.dataset_source_binding b
        JOIN ca_studio.connection_metadata m USING (connection_id)
        JOIN ca_studio.object_catalog c ON c.object_type='CONNECTION' AND c.object_id=b.connection_id
        JOIN ca_studio.object_catalog d ON d.object_type='DATASET' AND d.object_id=b.dataset_id
        WHERE lower(c.object_name)='postgres dev' AND lower(d.object_name)='itemgroup'
          AND m.connector_type='postgresql' AND b.source_kind='RELATION'
          AND b.source_document_version=d.current_version
    """).fetchall()
    if len(rows) != 1 or rows[0]["database_name"] == main_db.DBNAME:
        main_db.halt("PILOT_SOURCE_BINDING_UNVERIFIED")
    return rows[0]


def verify_source(conn, binding, username):
    identity = conn.execute("""
        SELECT current_database(),current_user,current_setting('transaction_read_only'),
               rolsuper,rolcreaterole,rolcreatedb,rolbypassrls,rolreplication
        FROM pg_catalog.pg_roles WHERE rolname=current_user
    """).fetchone()
    if identity is None or identity[:3] != (binding["database_name"], username, "on"):
        main_db.halt("PILOT_SOURCE_IDENTITY_UNVERIFIED")
    if any(identity[3:]):
        main_db.halt("PILOT_SOURCE_ROLE_PRIVILEGED")
    schema, relation = binding["source_schema"], binding["source_name"]
    target = conn.execute("""
        SELECT pg_catalog.has_schema_privilege(n.oid,'USAGE'),
               pg_catalog.has_schema_privilege(n.oid,'CREATE'),
               pg_catalog.has_table_privilege(c.oid,'SELECT'),
               pg_catalog.has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER'),
               pg_catalog.has_any_column_privilege(c.oid,'INSERT,UPDATE'),
               pg_catalog.pg_has_role(c.relowner,'MEMBER'),
               (SELECT count(*) FROM pg_catalog.pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=%s AND c.relname=%s AND c.relkind IN ('r','p','v','m')
    """, (schema, relation)).fetchone()
    if target is None or not target[0] or not target[2]:
        main_db.halt("PILOT_SOURCE_SELECT_UNAVAILABLE")
    if target[1] or any(target[3:6]):
        main_db.halt("PILOT_SOURCE_ROLE_CAN_WRITE")
    conn.execute(sql.SQL("SELECT 1 FROM {} LIMIT 1").format(sql.Identifier(schema, relation))).fetchone()
    return target[6]


def source_connect_error(exc):
    state = exc.sqlstate
    detail = str(exc).lower()
    if "no pg_hba.conf entry" in detail or "pg_hba.conf rejects connection" in detail:
        return "PILOT_SOURCE_PG_HBA_REJECTED"
    if state == "28P01" or "password authentication failed" in detail:
        return "PILOT_SOURCE_PASSWORD_REJECTED"
    if "no password supplied" in detail:
        return "PILOT_SOURCE_PASSWORD_REQUIRED"
    if "not permitted to log in" in detail:
        return "PILOT_SOURCE_ROLE_LOGIN_DISABLED"
    if state == "3D000" or ("database" in detail and "does not exist" in detail):
        return "PILOT_SOURCE_DATABASE_NOT_FOUND"
    if "permission denied for database" in detail:
        return "PILOT_SOURCE_DATABASE_CONNECT_DENIED"
    if state == "28000":
        return "PILOT_SOURCE_LOGIN_REJECTED"
    if any(term in detail for term in ("certificate", "ssl error", "tls error", "does not support ssl")):
        return "PILOT_SOURCE_TLS_FAILED"
    if "connection refused" in detail:
        return "PILOT_SOURCE_CONNECTION_REFUSED"
    if "could not translate host name" in detail:
        return "PILOT_SOURCE_DNS_FAILED"
    return "PILOT_SOURCE_CONNECT_FAILED"


def vault_key(*, create=False):
    directory = main_db.KEY_DIR
    key_file = directory / "postgres-dev-pilot-vault.key"
    if create:
        main_db.keydir()
        with tempfile.NamedTemporaryFile(dir=directory, prefix=".pilot-vault-") as temporary:
            temporary.write(AESGCM.generate_key(bit_length=256))
            temporary.flush()
            os.fsync(temporary.fileno())
            try:
                os.link(temporary.name, key_file)
            except FileExistsError:
                pass
    try:
        fd = os.open(key_file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        main_db.halt("PILOT_VAULT_KEY_UNAVAILABLE")
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            main_db.halt("PILOT_VAULT_KEY_PERMISSIONS")
        key = stream.read(33)
    if len(key) != 32:
        main_db.halt("PILOT_VAULT_KEY_INVALID")
    return key


def vault_context(binding, username, certificate_path, tls_name):
    certificate = Path(certificate_path).expanduser().read_bytes()
    context = {
        "connection_id": str(binding["connection_id"]),
        "host": binding["server_host"],
        "port": binding["server_port"],
        "database": binding["database_name"],
        "username": username,
        "tls_name": tls_name,
        "trusted_certificate_sha256": hashlib.sha256(certificate).hexdigest(),
    }
    return b"coreanalytics-studio-postgres-pilot-v1:" + json.dumps(
        context, sort_keys=True, separators=(",", ":")
    ).encode()


def stored_password(row, context, key):
    if row is None or row["key_version"] != 1:
        main_db.halt("PILOT_VAULT_ENTRY_UNAVAILABLE")
    try:
        return AESGCM(key).decrypt(bytes(row["nonce"]), bytes(row["ciphertext"]), context).decode()
    except (InvalidTag, UnicodeError, ValueError):
        main_db.halt("PILOT_VAULT_AUTHENTICATION_FAILED")


def vault_entry(conn, binding):
    return conn.execute("""
        SELECT key_version,nonce,ciphertext FROM ca_studio.connection_vault
        WHERE connection_id=%s
    """, (binding["connection_id"],)).fetchone()


def store_rekey(conn, binding, username, password, context, key):
    # All rekey attempts serialize on the connection row. Fail if MAIN changed
    # since the source credential was validated.
    conn.execute("LOCK TABLE ca_studio.dataset_source_binding IN SHARE MODE")
    conn.execute("SELECT 1 FROM ca_studio.connection_metadata WHERE connection_id=%s FOR UPDATE",
                 (binding["connection_id"],))
    if source_binding(conn) != binding:
        main_db.halt("PILOT_BINDING_CHANGED_RETRY")
    if binding["is_active"] or binding["credential_state"] != "REKEY_REQUIRED" or vault_entry(conn, binding):
        main_db.halt("PILOT_REKEY_REQUIRES_INACTIVE_UNKEYED_CONNECTION")
    nonce = os.urandom(12)
    ciphertext = AESGCM(key).encrypt(nonce, password.encode(), context)
    conn.execute("""
        INSERT INTO ca_studio.connection_vault(connection_id,key_version,nonce,ciphertext)
        VALUES (%s,1,%s,%s)
    """, (binding["connection_id"], nonce, ciphertext))
    conn.execute("""
        UPDATE ca_studio.connection_metadata
        SET login_username=%s,encrypt_transport=true,trust_server_certificate=false,credential_state='READY'
        WHERE connection_id=%s
    """, (username, binding["connection_id"]))
    conn.execute("""
        INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
        VALUES ('REKEY_POSTGRES_PILOT','CONNECTION',%s,'VERIFIED_INACTIVE')
    """, (binding["connection_id"],))
    if stored_password(vault_entry(conn, binding), context, key) != password:
        main_db.halt("PILOT_VAULT_ROUND_TRIP_FAILED")


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user", help="Override the username saved in the source connection")
    parser.add_argument("--source-host", help="Override the source hostname or IP for this pilot")
    parser.add_argument("--source-port", type=int, help="Override the source port for this pilot")
    parser.add_argument("--tls-server-name", help="Certificate DNS name when the source is reached by IP")
    parser.add_argument("--ssl-root-cert", help="Trusted CA file for a remote PostgreSQL source")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--rekey", action="store_true", help="Save a tested source credential in MAIN, inactive")
    mode.add_argument("--verify-rekey", action="store_true", help="Test the credential already in the native vault")
    args = parser.parse_args()
    if (args.source_host is None) != (args.source_port is None):
        parser.error("--source-host and --source-port must be supplied together")
    if args.source_port is not None and not 1 <= args.source_port <= 65535:
        parser.error("--source-port must be between 1 and 65535")
    if args.source_host is not None and (
        not args.source_host.isascii() or not all(c.isalnum() or c in ".:-" for c in args.source_host)
        or not args.source_host
    ):
        parser.error("--source-host must be a single hostname or IP address")
    if args.tls_server_name and (
        not args.ssl_root_cert or not args.tls_server_name.isascii()
        or not all(c.isalnum() or c in ".-" for c in args.tls_server_name)
    ):
        parser.error("--tls-server-name requires a DNS name and --ssl-root-cert")
    uses_vault = args.rekey or args.verify_rekey
    if uses_vault and (not args.ssl_root_cert or not args.tls_server_name):
        parser.error("--rekey and --verify-rekey require --ssl-root-cert and --tls-server-name")
    if args.verify_rekey and args.user is not None:
        parser.error("--verify-rekey uses the recorded username")
    if not sys.stdin.isatty():
        main_db.halt("PILOT_INTERACTIVE_TERMINAL_REQUIRED")

    admin_password = getpass.getpass("PostgreSQL MAIN administrator password: ")
    if not admin_password:
        main_db.halt("PILOT_MAIN_PASSWORD_REQUIRED")
    with main_db.connect("postgres", admin_password) as conn:
        binding = source_binding(conn)
        stored = vault_entry(conn, binding) if uses_vault else None
    if args.rekey and (binding["is_active"] or binding["credential_state"] != "REKEY_REQUIRED" or stored):
        main_db.halt("PILOT_REKEY_REQUIRES_INACTIVE_UNKEYED_CONNECTION")

    host = args.source_host or binding["server_host"]
    port = args.source_port or binding["server_port"]
    if uses_vault and (host, port) != (binding["server_host"], binding["server_port"]):
        main_db.halt("PILOT_VAULT_REQUIRES_IMPORTED_ENDPOINT")
    local = host in {"127.0.0.1", "::1", "localhost"}
    if args.ssl_root_cert:
        transport = {"sslmode": "verify-full", "sslrootcert": args.ssl_root_cert}
    else:
        transport = {"sslmode": "prefer" if local else "verify-full"}
    if args.tls_server_name:
        try:
            transport["hostaddr"] = str(ipaddress.ip_address(host))
        except ValueError:
            main_db.halt("PILOT_TLS_SERVER_NAME_REQUIRES_SOURCE_IP")
        host = args.tls_server_name

    username = args.user if args.user is not None else binding["login_username"]
    if not username or not username.strip():
        main_db.halt("PILOT_SOURCE_USERNAME_NOT_CONFIGURED")
    context = vault_context(binding, username, args.ssl_root_cert, args.tls_server_name) if uses_vault else None
    if args.verify_rekey:
        if binding["credential_state"] != "READY":
            main_db.halt("PILOT_REKEY_NOT_READY")
        source_password = stored_password(stored, context, vault_key())
    else:
        source_password = getpass.getpass(f"Password for {username} on postgres dev: ")
    if not source_password:
        main_db.halt("PILOT_SOURCE_PASSWORD_REQUIRED")
    try:
        source = psycopg.connect(
            host=host, port=port,
            dbname=binding["database_name"], user=username, password=source_password,
            connect_timeout=6, application_name="c1_postgres_source_pilot", **transport,
        )
    except psycopg.errors.ConnectionTimeout:
        main_db.halt("PILOT_SOURCE_CONNECT_TIMEOUT")
    except psycopg.OperationalError as exc:
        main_db.halt(source_connect_error(exc))
    with source:
        source.execute("SET TRANSACTION READ ONLY")
        source.execute("SET LOCAL statement_timeout = '5s'")
        source.execute("SET LOCAL lock_timeout = '2s'")
        columns = verify_source(source, binding, username)
    if args.rekey:
        key = vault_key(create=True)
        with main_db.connect("postgres", admin_password, readonly=False) as conn:
            store_rekey(conn, binding, username, source_password, context, key)
        print("PASS POSTGRES_SOURCE_REKEY credential stored and verified; connection remains inactive")
    del source_password, admin_password
    print(f"PASS POSTGRES_SOURCE_PILOT SELECT verified, columns={columns}; no data rows displayed")


if __name__ == "__main__":
    try:
        run()
    except main_db.Blocked as exc:
        print(f"BLOCKED {exc}", file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as exc:
        # Connection errors can contain hostnames or server configuration.
        state = getattr(exc, "sqlstate", None)
        print(f"BLOCKED POSTGRES_SOURCE_PILOT {state or type(exc).__name__}", file=sys.stderr)
        sys.exit(2)
