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

    def test_notifications_does_not_start_release(self):
        (self.bin/'check-notifications-140.py').touch()
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(self.root/'.ssh/coreanalytics-140-control'))
            result=self.launch('--notifications')
            self.assertEqual(result.returncode,0,result.stderr)
        calls=self.log.read_text()
        self.assertIn('exec -T data-alert-worker python -B -',calls)
        for denied in ('scp ', 'docker load', 'mktemp', 'server-140.py', 'migration'):
            self.assertNotIn(denied,calls)

    def test_image_transfer_stops_before_load_on_export_error(self):
        for name in ('server-140.py','server-134-windows.py','probe-134-windows.py','verify-image-131.py',
                     'images-134-windows.lock','images-134-briefing.lock','test-140-api.py',
                     'test-134-briefing-nginx.sh','test-140-reader.py'):
            (self.bin/name).touch()
        (self.root/'docker-compose.140.prod.yml').touch()
        (self.bin/'images-140.lock').write_bytes(launcher.with_name('images-140.lock').read_bytes())
        for name in ('docker','ssh','scp','python3','df'):
            f=self.bin/name
            f.write_text('''#!/bin/bash
echo "${0##*/} $*" >> "$HOME/calls"
case "${0##*/} $*" in
  "df "*) echo header; echo "disk 20000000 1 19999999" ;;
  "ssh "*mktemp*) echo /tmp/ca140.abcdefgh ;;
  "ssh "*"cat > "*) gzip -t ;;
  "docker "*"context inspect"*) echo unix:///test ;;
  "docker "*".Size"*) echo 1024 ;;
  "docker "*"image inspect"*) awk -v arg="$*" 'index(arg, $2) {print $3, "linux/amd64"}' "$HOME/scripts/images-140.lock" ;;
  "docker "*" save "*)
    echo partial
    if [[ -e $HOME/failure ]]; then exit 1; fi ;;
esac
exit 0
''')
            f.chmod(0o700)
        with socket.socket(socket.AF_UNIX) as sock:
            sock.bind(str(self.root/'.ssh/coreanalytics-140-control'))
            flag=self.root/'failure'
            flag.touch()
            result=self.launch('--preflight')
            self.assertNotEqual(result.returncode,0)
            self.assertIn('Ekspor atau transfer',result.stderr)
            calls=self.log.read_text()
            self.assertNotIn('docker load',calls)
            self.assertNotIn('python3 -Bu',calls)
            flag.unlink()
            self.log.write_text('')
            result=self.launch('--preflight')
            self.assertEqual(result.returncode,0,result.stderr)
            calls=self.log.read_text()
            self.assertEqual(calls.count(' save '),4)
            self.assertEqual(calls.count('docker load -i'),4)
            self.assertIn('python3 -Bu',calls)
            self.log.write_text('')
            result=self.launch('--probe')
            self.assertEqual(result.returncode,0,result.stderr)
            server, = (line for line in self.log.read_text().splitlines() if 'python3 -Bu' in line)
            self.assertTrue(server.startswith('ssh -nT '))
            self.assertTrue(server.endswith(' --probe'))


if __name__=='__main__':
    unittest.main()
