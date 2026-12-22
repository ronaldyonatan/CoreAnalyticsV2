"""Install or remove the per-user local Docker Desktop queue consumer on macOS."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

from local import HERE, ROOT, check_local, sql

LABEL = 'local.coreanalytics.studio-provisioner'
DOMAIN = f'gui/{os.getuid()}'
FILE = Path.home() / 'Library' / 'LaunchAgents' / (LABEL + '.plist')


def launch(*args,check=True):
    return subprocess.run(['/bin/launchctl',*args],check=check,stdout=subprocess.DEVNULL,
                          stderr=None if check else subprocess.DEVNULL).returncode


def configure(remove):
    if sys.platform != 'darwin' or os.getuid()==0:
        raise SystemExit('Run as your local macOS user')
    script = str(HERE/'provision.py')
    if FILE.exists() and script not in plistlib.loads(FILE.read_bytes())['ProgramArguments']:
        raise SystemExit('Existing agent belongs to a different checkout')
    if not remove:
        check_local()
        if sql("SELECT count(state)>=0 FROM ca_saas.studio_instance") != 't':
            raise SystemExit('Run apply-local.sh first')
    if launch('print',DOMAIN+'/'+LABEL,check=False)==0:
        if not FILE.exists():
            raise SystemExit('Unmanaged job with same name')
        launch('bootout',DOMAIN+'/'+LABEL)
    if remove:
        FILE.unlink(missing_ok=True)
        print('Local provisioner removed. Existing instances retained.')
        return
    spec = dict(Label=LABEL,ProgramArguments=[sys.executable,'-B','-E','-s',script],
                WorkingDirectory=str(ROOT),RunAtLoad=True,KeepAlive=True,ThrottleInterval=20,
                ProcessType='Background',EnvironmentVariables={
                    'PATH':str(Path(shutil.which('docker')).parent)+':/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
                    'DOCKER_CONTEXT':'desktop-linux'})
    FILE.parent.mkdir(exist_ok=True)
    FILE.write_bytes(plistlib.dumps(spec))
    launch('bootstrap',DOMAIN,str(FILE))
    print('Installed',LABEL)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--remove',action='store_true')
    configure(parser.parse_args().remove)
