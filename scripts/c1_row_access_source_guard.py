"""Reject an unexpected SQL source before building a row-access installer."""
import re


def validate_row_access_rpc(source):
    if not isinstance(source, str):
        raise ValueError('ROW_ACCESS_RPC_SOURCE_INVALID')
    required = (
        r'\bCREATE\s+OR\s+ALTER\s+PROCEDURE\s+(?:\[studio\]|studio)\.(?:\[spDatasetRowAccessRpc\]|spDatasetRowAccessRpc)\b',
        r'DATASET_ROW_ACCESS_V1',
        r'fnObjectAccessHmac256',
        r'object_access_rpc_nonce',
        r'PIPELINE_SOURCE_STATUS',
        r"@Action\s+NOT\s+IN\s*\(\s*'RESOLVE'\s*,\s*'GET'\s*,\s*'SET'\s*,\s*'ENABLE'\s*,\s*'DISABLE'\s*,\s*'PIPELINE_SOURCE_STATUS'\s*\)",
    )
    if any(not re.search(pattern, source, re.IGNORECASE) for pattern in required):
        raise ValueError('ROW_ACCESS_RPC_SOURCE_INVALID')
