"""Immutable Parquet publication using Alibaba OSS and an ECS instance role."""
import hashlib
import json
import os
import re
import tempfile
import uuid
from urllib.parse import urlsplit


SETTINGS = (
    'STUDIO_PARQUET_STORAGE', 'STUDIO_PARQUET_OSS_BUCKET',
    'STUDIO_PARQUET_OSS_ENDPOINT', 'STUDIO_PARQUET_OSS_PREFIX',
)
MAX_MANIFEST = 1024 * 1024
PART = re.compile(r'part-[A-Za-z0-9_.-]+\.parquet', re.ASCII)


class StorageError(RuntimeError):
    pass


def candidates_enabled():
    return os.getenv('STUDIO_PARQUET_STORAGE') == 'oss' and os.getenv('STUDIO_OSS_CANDIDATES') == '1'


def manifest_digest(manifest):
    raw = json.dumps(manifest, sort_keys=True, separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def finish_activation(conn, storage, output_id):
    """Called after the signed decision or worker CAS, before its transaction commits."""
    sql = 'SELECT ca_studio.oss_candidate_activation(%s::uuid,%s)'
    item = conn.execute(sql, (output_id, False)).fetchone()[0]
    if item is None:  # A pre-migration candidate already has a permanent manifest.
        return
    storage.promote_candidate(item['run'], item['digest'])
    if conn.execute(sql, (output_id, True)).fetchone()[0] != item:
        raise StorageError('OSS activation changed')


def configured_storage():
    mode = os.getenv('STUDIO_PARQUET_STORAGE', 'local')
    if mode == 'local':
        return None
    if mode != 'oss':
        raise StorageError('STUDIO_PARQUET_STORAGE must be local or oss')
    bucket, endpoint, prefix = (os.environ.get(key, '') for key in SETTINGS[1:])
    url = urlsplit(endpoint)
    region = re.fullmatch(r'oss-([a-z0-9]+(?:-[a-z0-9]+)+?)(?:-internal)?\.aliyuncs\.com', url.netloc)
    if (not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket)
            or url.scheme != 'https' or not region or url.path not in ('', '/')
            or url.query or url.fragment
            or any(not re.fullmatch(r'[A-Za-z0-9_-]+', part) for part in prefix.split('/'))):
        raise StorageError('Invalid OSS bucket, HTTPS endpoint or prefix')
    import alibabacloud_oss_v2 as oss
    from alibabacloud_credentials.provider.ecs_ram_role import EcsRamRoleCredentialsProvider

    identity = EcsRamRoleCredentialsProvider(disable_imds_v1=True, async_update_enabled=False)

    def get_credentials():
        credential = identity.get_credentials()
        return oss.Credentials(credential.get_access_key_id(), credential.get_access_key_secret(),
                               credential.get_security_token())

    config = oss.config.load_default()
    config.region = region.group(1)
    config.endpoint = endpoint.rstrip('/')
    config.credentials_provider = oss.credentials.CredentialsProviderFunc(get_credentials)
    return OssStorage(oss, oss.Client(config), bucket, prefix)


def _uuid(value):
    if not isinstance(value, str) or str(uuid.UUID(value)) != value:
        raise StorageError('Invalid OSS run identifier')
    return value


class OssStorage:
    def __init__(self, sdk, client, bucket, prefix, *, candidate=False, expected_digest=None):
        self.sdk = sdk
        self.client = client
        self.bucket = bucket
        self.prefix = prefix + '/_candidates' if candidate else prefix
        self._candidate = candidate
        self._expected_digest = expected_digest

    def candidates(self, expected_digest=None):
        if self._candidate:
            raise StorageError('Invalid nested candidate storage')
        return OssStorage(self.sdk, self.client, self.bucket, self.prefix,
                          candidate=True, expected_digest=expected_digest)

    def _key(self, run_id, relative):
        return f'{self.prefix}/{_uuid(run_id)}/{relative}'

    def _put(self, run_id, relative, body, length):
        request = self.sdk.PutObjectRequest(bucket=self.bucket, key=self._key(run_id, relative),
                                             body=body, content_length=length, forbid_overwrite=True)
        try:
            self.client.put_object(request)
        except self.sdk.exceptions.OperationError:
            raise StorageError('OSS object upload failed') from None

    def _get(self, run_id, relative):
        return self.client.get_object(self.sdk.GetObjectRequest(
            bucket=self.bucket, key=self._key(run_id, relative),
        )).body

    def publish(self, staging, manifest):
        run_id = manifest['run_id']
        attempt = str(uuid.uuid4())
        outputs = manifest['outputs']
        if self._candidate and (len(outputs) != 1 or outputs[0].get('id') != 'output'
                                or outputs[0].get('path') != 'output-0'):
            raise StorageError('Invalid OSS candidate')
        manifest = {**manifest, 'oss_attempt': attempt, 'outputs': []}
        uploads = []
        # The fixed manifest key is the commit point. Competing attempts write
        # distinct part keys and cannot replace the winning manifest.
        for index, output in enumerate(outputs):
            directory = f'output-{index}'
            parts = sorted((staging / directory).glob('part-*.parquet'))
            if not 1 <= len(parts) <= 10000 or any(not PART.fullmatch(part.name) for part in parts):
                raise StorageError('Invalid Parquet parts for OSS')
            uploads.extend((part, f'{attempt}/{directory}/{part.name}') for part in parts)
            manifest['outputs'].append({**output, 'oss_parts': [part.name for part in parts]})
            if self._candidate:
                hashes = {}
                for part in parts:
                    with part.open('rb') as stream:
                        hashes[part.name] = hashlib.file_digest(stream, 'sha256').hexdigest()
                manifest['outputs'][-1]['oss_sha256'] = hashes
        raw = json.dumps(manifest, ensure_ascii=False, allow_nan=False).encode()
        if len(raw) > MAX_MANIFEST:
            raise StorageError('OSS manifest exceeds size limit')
        written = []
        try:
            for part, key in uploads:
                with part.open('rb') as stream:
                    self._put(run_id, key, stream, part.stat().st_size)
                written.append(key)
        except Exception:
            # The manifest PUT has not started. Only this unique attempt's
            # successfully uploaded temporary parts are safe to remove.
            if self._candidate:
                for relative in written:
                    self._delete_candidate(run_id, relative)
            raise
        # After an ambiguous manifest PUT the caller must reconcile by run ID.
        self._put(run_id, 'manifest.json', raw, len(raw))

    def manifest(self, run_id):
        try:
            body = self._get(run_id, 'manifest.json')
        except self.sdk.exceptions.OperationError as exc:
            if getattr(exc.unwrap(), 'code', None) == 'NoSuchKey':
                return None
            raise StorageError('OSS manifest read failed') from None
        raw = bytearray()
        try:
            for chunk in body.iter_bytes():
                raw.extend(chunk)
                if len(raw) > MAX_MANIFEST:
                    raise StorageError('OSS manifest exceeds size limit')
        finally:
            body.close()
        manifest = json.loads(raw)
        if self._expected_digest is not None and manifest_digest(manifest) != self._expected_digest:
            raise StorageError('OSS candidate manifest changed')
        if (not isinstance(manifest, dict) or manifest.get('version') != 1 or manifest.get('run_id') != run_id
                or not isinstance(manifest.get('outputs'), list) or not 1 <= len(manifest['outputs']) <= 6):
            raise StorageError('Invalid OSS manifest')
        _uuid(manifest.get('oss_attempt'))
        for index, output in enumerate(manifest['outputs']):
            if not isinstance(output, dict):
                raise StorageError('Invalid OSS manifest output')
            parts = output.get('oss_parts')
            if (output.get('path') != f'output-{index}' or not isinstance(parts, list)
                    or not 1 <= len(parts) <= 10000
                    or any(not isinstance(name, str) or not PART.fullmatch(name) for name in parts)
                    or len(set(parts)) != len(parts)):
                raise StorageError('Invalid OSS manifest parts')
            if self._candidate:
                hashes = output.get('oss_sha256')
                if (len(manifest['outputs']) != 1 or output.get('id') != 'output'
                        or not isinstance(hashes, dict) or set(hashes) != set(parts)
                        or any(not re.fullmatch('[0-9a-f]{64}', str(h)) for h in hashes.values())):
                    raise StorageError('Invalid OSS candidate manifest')
        return manifest

    def download_output(self, manifest, output, destination):
        destination.mkdir(parents=True, exist_ok=False)
        for name in output['oss_parts']:
            key = f"{manifest['oss_attempt']}/{output['path']}/{name}"
            try:
                body = self._get(manifest['run_id'], key)
            except self.sdk.exceptions.OperationError:
                raise StorageError('OSS Parquet part read failed') from None
            try:
                digest = hashlib.sha256() if 'oss_sha256' in output else None
                with (destination / name).open('xb') as stream:
                    for chunk in body.iter_bytes():
                        stream.write(chunk)
                        if digest is not None:
                            digest.update(chunk)
                if digest is not None and digest.hexdigest() != output['oss_sha256'][name]:
                    raise StorageError('OSS part checksum mismatch')
            finally:
                body.close()
        (destination / '_SUCCESS').touch()

    def _hash_part(self, run, key, destination=None):
        body = self._get(run, key)
        digest = hashlib.sha256()
        try:
            for chunk in body.iter_bytes():
                digest.update(chunk)
                if destination is not None:
                    destination.write(chunk)
        finally:
            body.close()
        return digest.hexdigest()

    def promote_candidate(self, run, expected_digest):
        """Immutable copy. A retry can reuse only exactly matching bytes."""
        source = self.candidates(expected_digest)
        manifest = source.manifest(run)
        if not manifest or manifest_digest(manifest) != expected_digest:
            raise StorageError('OSS candidate not found')
        existing = self.manifest(run)
        if existing is not None and existing != manifest:
            raise StorageError('OSS active manifest conflict')
        output = manifest['outputs'][0]
        for name in output['oss_parts']:
            key = f"{manifest['oss_attempt']}/output-0/{name}"
            expected = output['oss_sha256'][name]
            if existing is None:
                # Bound memory to one chunk, and disk to one part. Reuse the
                # attempt UUID so a retry cannot create an extra active copy.
                with tempfile.TemporaryFile() as part:
                    if source._hash_part(run, key, part) != expected:
                        raise StorageError('OSS candidate corrupted')
                    size = part.tell()
                    part.seek(0)
                    try:
                        self._put(run, key, part, size)
                    except StorageError:
                        # PUT may have committed before a timeout.
                        if self._hash_part(run, key) != expected:
                            raise
                        continue
            if self._hash_part(run, key) != expected:
                raise StorageError('OSS active part verification failed')
        if existing is None:
            raw = json.dumps(manifest, ensure_ascii=False, allow_nan=False).encode()
            self._put(run, 'manifest.json', raw, len(raw))
            if self.manifest(run) != manifest:
                raise StorageError('OSS activation verification failed')

    def _delete_candidate(self, run, relative):
        if not self._candidate:
            raise StorageError('Cannot delete permanent objects')
        try:
            self.client.delete_object(self.sdk.DeleteObjectRequest(
                bucket=self.bucket, key=self._key(run, relative)))
        except self.sdk.exceptions.OperationError:
            raise StorageError('OSS retirement failed') from None

    def retire_dataset_output(self, run_id):
        """Only delete staged objects, part files first for retries. Never fall back to legacy keys."""
        source = self.candidates()
        manifest = source.manifest(run_id)
        if manifest is None:
            return
        keys = [f"{manifest['oss_attempt']}/output-0/{name}" for name in manifest['outputs'][0]['oss_parts']]
        for relative in [*keys, 'manifest.json']:
            source._delete_candidate(run_id, relative)
