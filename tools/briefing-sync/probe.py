"""One bounded preflight pass, with no application credentials or database."""
from datetime import datetime
from pathlib import Path
import ssl
import sys
import requests

import lasik_public
import sync

now = datetime.now(sync.WIB)
out = Path('/out')
ssl.create_default_context()
if sys.argv[1:] == ['--offline']:
    idx = sync.update({}, now, lambda url: None)
    lasik = lasik_public.update({}, now, lambda url: 'User-agent: *\nDisallow: /')
elif not sys.argv[1:]:
    idx = sync.update({}, now)
    lasik = lasik_public.update({}, now)
    read = [item['provider'] for item in lasik['sources'] if item['pages']]
    print('Laporan BEI:', sorted(idx['reports']), 'Situs LASIK terbaca:', len(read), '/', len(lasik['sources']))
    if set(idx['reports']) != set(sync.TICKERS) or not read:
        raise SystemExit('Sumber belum siap. Periksa DNS, HTTPS keluar, izin IDX dan status sumber.')
else:
    raise SystemExit('Invalid arguments')
sync.publish(out/'idx.json', idx)
sync.publish(out/'lasik.json', lasik)
print('PASS briefing feeds')
