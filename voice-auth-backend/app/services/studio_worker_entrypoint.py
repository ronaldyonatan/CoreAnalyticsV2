"""Start a Compose worker with the configured unprivileged Parquet identity."""
import grp
import os
import pwd
import sys


def main():
    uid = int(os.getenv('CORE_STUDIO_UID', '185'))
    gid = int(os.getenv('CORE_STUDIO_GID', '185'))
    if not (1 <= uid <= 65534 and 1 <= gid <= 65534) or len(sys.argv) < 2:
        raise SystemExit('STUDIO_WORKER_RUNTIME_IDENTITY_INVALID')

    try:
        name = pwd.getpwuid(uid).pw_name
    except KeyError:
        name = f'coreanalytics-worker-{uid}'
        with open('/etc/passwd', 'a', encoding='ascii') as passwd:
            passwd.write(f'{name}:x:{uid}:{gid}:Data Studio worker:/tmp:/bin/false\n')
    try:
        grp.getgrgid(gid)
    except KeyError:
        with open('/etc/group', 'a', encoding='ascii') as groups:
            groups.write(f'coreanalytics-worker-{gid}:x:{gid}:\n')

    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
    os.environ.update(HOME='/tmp', USER=name, LOGNAME=name)
    os.execvp(sys.argv[1], sys.argv[1:])


if __name__ == '__main__':
    main()
