"""Transport policy for PostgreSQL application and worker logins."""
from pathlib import Path

LOOPBACK = {'127.0.0.1', 'localhost', '::1'}


def postgres_transport(environ, prefix, host):
    ca = environ.get(f'{prefix}_SSLROOTCERT')
    if not ca and host in LOOPBACK:
        return {}
    if not ca or not Path(ca).is_absolute() or not Path(ca).is_file():
        raise RuntimeError('PG_REMOTE_REQUIRES_TRUSTED_CA')
    return {'sslmode': 'verify-full', 'sslrootcert': ca, 'gssencmode': 'disable'}
