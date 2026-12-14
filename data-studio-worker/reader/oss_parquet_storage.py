"""Immutable Parquet publication using Alibaba OSS and an ECS instance role."""
import json
import os
import re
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
    def __init__(self, sdk, client, bucket, prefix):
        self.sdk = sdk
        self.client = client
        self.bucket = bucket
        self.prefix = prefix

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
        raw = json.dumps(manifest, ensure_ascii=False, allow_nan=False).encode()
        if len(raw) > MAX_MANIFEST:
            raise StorageError('OSS manifest exceeds size limit')
        for part, key in uploads:
            with part.open('rb') as stream:
                self._put(run_id, key, stream, part.stat().st_size)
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
                with (destination / name).open('xb') as stream:
                    for chunk in body.iter_bytes():
                        stream.write(chunk)
            finally:
                body.close()
        (destination / '_SUCCESS').touch()

    def retire_dataset_output(self, run_id):
        """Remove only the dataset output selected by the authorized DB claim.

        Keep the immutable manifest for retry after partial deletion. Callers
        must hold the shared artifact lock and a valid retirement lease.
        """
        manifest = self.manifest(run_id)
        if manifest is None:
            raise StorageError('OSS retirement manifest missing')
        matches = [output for output in manifest['outputs'] if output.get('id') == 'output']
        if len(matches) != 1 or matches[0]['path'] != 'output-0':
            raise StorageError('OSS retirement output invalid')
        output = matches[0]
        for name in output['oss_parts']:
            relative = f"{manifest['oss_attempt']}/{output['path']}/{name}"
            try:
                self.client.delete_object(self.sdk.DeleteObjectRequest(
                    bucket=self.bucket, key=self._key(run_id, relative)))
            except self.sdk.exceptions.OperationError:
                raise StorageError('OSS retirement failed') from None
