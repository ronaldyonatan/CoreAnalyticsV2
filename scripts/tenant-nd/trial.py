"""Only local Docker Desktop: a synthetic native identity provider, no access to native user records."""
import json
from pathlib import Path
import sys

cache = Path('.release-backups/tenant-nd').resolve()
release = cache/(cache/'current').read_text()
sys.path.insert(0,str(release))
from runtime import Instance, require
require(Path('.env.native-mode').read_text().strip()=='STUDIO_COMPOSE_TARGET=1','Local only')
state = cache/'trial'
state.mkdir(exist_ok=True)
instance = Instance(state, trial=True)
require(instance.docker('context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}').startswith('unix://'),'Local only')
admin = 'e4290af0-0947-45f8-91e0-ec912528aaf8'
def fake(uid, manager):
    return json.dumps(dict(success=True,code='SESSION_VALID', user=dict(username='ronald',user_id=uid,display_name='Trial Admin'),
        access=dict(groups=[dict(group_code='ADMIN' if manager else 'MEMBER')],
                    menus=[dict(menu_code=m.upper(),route_key=m) for m in
                           ['user_management','group_management','data_studio','my_account','dashboard_folder']])))
config = state/'trial.conf'
config.write_text("""server {
    listen 80;
    root /usr/share/nginx/html;
    location = /voice-api/api/auth/session {
        default_type application/json;
        if ($cookie_core_session = "pg.%s") { return 200 '%s'; }
        if ($cookie_core_session = "pg.%s") { return 200 '%s'; }
        if ($cookie_core_session = "pg.%s") { return 200 '%s'; }
        return 401 '{}';
    }
    location /voice-api/ { default_type application/json; return 404 '{}'; }
    %s
}
"""%('a'*64,fake(admin,True),'b'*64,fake(admin,False),'c'*64,fake('56682f4f-374e-4b36-b0b9-ab4ce37e9f8d',True),
(release/'location.conf').read_text()))
config.chmod(0o644)
instance.provision(admin, dict(platform='linux/amd64', image=instance.image('voice-dashboard'), networks=['entry','test'],
        ports=['127.0.0.1:18094:80'], volumes=[str(config)+':/etc/nginx/conf.d/default.conf:ro',
        str(release/'web')+':/usr/share/nginx/html:ro']))
