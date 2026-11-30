"""Offline E6-E4A AES-GCM security contract; uses synthetic credentials only."""
import base64
import os
from copy import deepcopy
from uuid import uuid4

from app.services.studio_connection_vault_pg import VaultError, seal, unseal


def denied(fn, code):
    try:
        fn()
    except VaultError as exc:
        assert str(exc) == code, (str(exc), code)
    else:
        raise AssertionError('Expected ' + code)


def main():
    original = {k: os.environ.get(k) for k in ('E6E4_VAULT_TEST_ONLY', 'CORE_IDENTITY_PG_DATABASE', 'E6E4_VAULT_KEY_B64')}
    try:
        os.environ.pop('E6E4_VAULT_TEST_ONLY', None)
        denied(lambda: seal(str(uuid4()), 'synthetic'), 'VAULT_TEST_DISABLED')
        os.environ['E6E4_VAULT_TEST_ONLY'] = 'YES_LOCAL_ONLY'
        os.environ['CORE_IDENTITY_PG_DATABASE'] = 'coreanalytics_c1_test'
        os.environ['E6E4_VAULT_KEY_B64'] = base64.b64encode(os.urandom(32)).decode()
        a, b = str(uuid4()), str(uuid4())
        env = seal(a, 'synthetic-test-token-DO-NOT-USE')
        assert unseal(a, env) == 'synthetic-test-token-DO-NOT-USE'
        assert env['ciphertext'] != b'synthetic-test-token-DO-NOT-USE'
        denied(lambda: unseal(b, env), 'VAULT_AUTHENTICATION_FAILED')
        broken = deepcopy(env)
        broken['ciphertext'] = broken['ciphertext'][:-1] + bytes([broken['ciphertext'][-1] ^ 1])
        denied(lambda: unseal(a, broken), 'VAULT_AUTHENTICATION_FAILED')
        os.environ['CORE_IDENTITY_PG_DATABASE'] = 'coreanalytics'
        denied(lambda: unseal(a, env), 'VAULT_DATABASE_NOT_APPROVED')
        print('PASS: AES-256-GCM roundtrip, bound UUID, tamper rejection, test-only gate')
        print('RESULT: E6-E4A OFFLINE VAULT CONTRACT PASS')
    finally:
        for k, v in original.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


if __name__ == '__main__':
    main()
