"""Local Docker entry point. Use the same bounded query engine as the native reader."""
import json
import os
import shutil
import sys
from tempfile import NamedTemporaryFile

import duckdb
from dataset_analyze import TooWide, analyze


def main():
    payload = json.load(sys.stdin)
    meta = payload['meta']
    # DuckDB can reopen paths. Only give it a private copy of the authorized descriptor.
    with os.fdopen(payload['fd'], 'rb') as source, NamedTemporaryFile(suffix='.parquet') as tmp:
        shutil.copyfileobj(source, tmp)
        tmp.flush()
        try:
            result = analyze(meta, [(tmp.name,)], meta['total'], payload['spec'])
            encoded = json.dumps(result, allow_nan=False, ensure_ascii=False).encode()
            if len(encoded) > 4000000:
                return 3
            sys.stdout.buffer.write(encoded)
        except TooWide:
            return 3
        except (KeyError, ValueError, TypeError, IndexError, OverflowError, duckdb.Error):
            return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
