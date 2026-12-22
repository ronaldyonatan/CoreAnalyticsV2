"""Combined local reader. One immutable token, network and pair of volumes per process."""
import os
from pathlib import Path
import sys


def application():
    from server import create_app, LocalAuditStorage
    from dataset_analyze import register
    from health_duplicates import create_app as health_app

    if os.environ.get('STUDIO_PARQUET_STORAGE')!='local' or os.getenv('STUDIO_HISTORICAL_MODE')=='oss':
        raise RuntimeError('Local storage required')
    token = Path('/run/secrets/parquet_reader_secret').read_text().strip()
    if os.geteuid()==0:
        os.setgroups([])
        os.setgid(185)
        os.setuid(185)
    if os.geteuid()!=185 or os.getegid()!=185:
        raise RuntimeError('Reader identity invalid')
    root = '/var/lib/coreanalytics/parquet'
    audit = '/var/lib/coreanalytics/audit'
    if not Path(root).is_dir() or os.access(root,os.W_OK):
        raise RuntimeError('Read-only Parquet volume required')
    parquet = create_app(root, token, audits=LocalAuditStorage(audit))
    health = health_app(root,audit,token)
    register(health,root,audit,token)

    def route(environ, respond):
        # Retain both original readers' authentication, request limits and caches.
        if environ['PATH_INFO'] in ('/internal/analyze','/internal/duplicates'):
            return health(environ,respond)
        return parquet(environ,respond)
    return route


if __name__=='__main__':
    app = application()
    from gunicorn.app.base import BaseApplication
    if '--check' in sys.argv:
        print('READER_CHECK_OK',flush=True)
        sys.exit(0)

    class Reader(BaseApplication):
        def load_config(self):
            for key,value in dict(bind='0.0.0.0:8090', user=185, group=185, workers=1, threads=4,
                                  timeout=90,graceful_timeout=70,accesslog=None).items():
                self.cfg.set(key,value)

        def load(self):
            return app
    Reader().run()
