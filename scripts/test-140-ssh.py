"""Offline Mac launcher tests. No connections, Docker daemon or server required."""
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest

launcher = Path(__file__).resolve().with_name('deploy-production-140.sh')


class ConnectTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.bin=self.root/'scripts'
        self.bin.mkdir()
        (self.root/'.ssh').mkdir()
        (self.root/'.env.native-mode').write_text('STUDIO_COMPOSE_TARGET=1\n')
        (self.bin/launcher.name).write_bytes(launcher.read_bytes())
        self.log=self.root/'calls'
        for name in ('ssh','docker','scp'):
            f=self.bin/name
            f.write_text('''#!/bin/bash
echo "${0##*/} $*" >> "$HOME/calls"
[[ ${0##*/} == ssh ]] || exit 89
if [[ "$1" == -MNf ]]; then exit 255; fi
if [[ "$1" == -nT && "$*" == *"test -r"* ]]; then echo "SSH tersambung"; fi
exit 0
''')
            f.chmod(0o700)

    def launch(self, mode):
        return subprocess.run(['/bin/bash',str(self.bin/launcher.name),mode],
            env=dict(HOME=str(self.root), PATH=f'{self.bin}:/usr/bin:/bin'),
            capture_output=True,text=True)

    def test_preflight_stops_on_ssh_failure(self):
        result=self.launch('--preflight')
        self.assertEqual(result.returncode,255)
        self.assertIn('Sesi SSH belum terbentuk',result.stderr)
        self.assertEqual(len(self.log.read_text().splitlines()),1)

    def test_password_first_and_host_check(self):
        result=self.launch('--connect')
        self.assertEqual(result.returncode,255)
        self.assertIn('StrictHostKeyChecking=yes',self.log.read_text())
        self.assertIn('PreferredAuthentications=keyboard-interactive,password',self.log.read_text())

    def test_status_only_reads_existing_session(self):
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(self.root/'.ssh/coreanalytics-140-control'))
            for mode in ('--connect','--status','--disconnect'):
                result=self.launch(mode)
                self.assertEqual(result.returncode,0,result.stderr)
        calls=self.log.read_text()
        self.assertIn('STUDIO_COMPOSE_TARGET=2',calls)
        self.assertIn('compose-native.sh ps',calls)
        self.assertIn('-O exit',calls)
        for denied in ('-MNf','scp ','docker ','mktemp','server-140.py'):
            self.assertNotIn(denied,calls)


if __name__=='__main__':
    unittest.main()
