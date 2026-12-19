"""Private Studio decks. A meeting grants project members read access to one revision only."""
import base64
import struct
import re
from uuid import uuid4

from flask import request
from psycopg import Error
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from app.services.identity_pg_connection import identity_connect
from app.services.session_security import valid_csrf


def uid(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', value))


def label(value, limit=120):
    return isinstance(value, str) and 0 < len(value.strip()) <= len(value) <= limit and '\0' not in value


def number(n, low, high):
    return type(n) is int and low <= n <= high


def image_ok(url):
    if not isinstance(url, str) or not url.startswith('data:image/png;base64,') or len(url)>1500000:
        return False
    try:
        raw=base64.b64decode(url.split(',',1)[1],validate=True)
        return (len(raw)>45 and raw[:8]==b'\x89PNG\r\n\x1a\n' and raw[12:16]==b'IHDR'
                and raw[-12:]==b'\x00\x00\x00\x00IEND\xaeB`\x82'
                and all(1<=n<=1920 for n in struct.unpack('>II',raw[16:24])))
    except ValueError:
        return False


def valid_item(item):
    if not isinstance(item,dict):
        return False
    x,y = item.get('x'), item.get('y')
    if not (number(x,0,1280) and number(y,0,720)
            and number(item.get('w'),80,1280-x) and number(item.get('h'),40,720-y)):
        return False
    fields = set(item)-{'kind','x','y','w','h'}
    if item.get('kind')=='text':
        return (fields=={'text','color','size','bold','align'} and isinstance(item['text'],str)
                and len(item['text'])<=3000 and '\0' not in item['text'] and number(item['size'],14,100)
                and type(item['bold']) is bool and item['align'] in ('left','center','right')
                and isinstance(item['color'],str) and bool(re.fullmatch('#[0-9a-fA-F]{6}',item['color'])))
    if item.get('kind')=='chart':
        return (fields-{'view'}=={'chartId'} and uid(item['chartId']) and item['w']>=320 and item['h']>=280
                and item.get('view','original') in ('original','summary','trend','ranking','branches'))
    return item.get('kind')=='image' and fields=={'src'} and image_ok(item['src'])


def valid_filters(settings):
    if settings is None:
        return True
    if not isinstance(settings,dict) or set(settings)-{'quarter'}!={'dataset_id','dataset_kind','dateField','yearOnly','branchField','year','branch'}:
        return False
    date,branch=settings['dateField'],settings['branchField']
    return (uid(settings['dataset_id']) and settings['dataset_kind'] in ('STORED','PARQUET','DIRECT')
            and type(settings['yearOnly']) is bool
            and ('quarter' not in settings or (number(settings['quarter'],1,4) and bool(settings['year']) and not settings['yearOnly']))
            and (date=='' or label(date,128)) and (branch=='' or label(branch,128)) and date!=branch
            and (settings['year']=='' or bool(date and isinstance(settings['year'],str)
                 and re.fullmatch('[1-9][0-9]{3}',settings['year']) and int(settings['year'])<=9998))
            and (settings['branch']=='' or bool(branch and label(settings['branch'],256) and settings['branch']!='(NULL)')))


def valid_deck(body):
    if not isinstance(body,dict) or set(body)-{'filters'}!={'name','version','slides'} or not label(body['name']) or not valid_filters(body.get('filters')):
        return False
    slides=body['slides']
    return (number(body['version'],0,2147483646) and isinstance(slides,list) and 1<=len(slides)<=60
            and all(isinstance(s,dict) and set(s)=={'name','items'} and label(s['name'])
                    and isinstance(s['items'],list) and len(s['items'])<=24
                    and all(valid_item(i) for i in s['items']) for s in slides))


def designer(cur,user):
    cur.execute("""SELECT 1 FROM ca_identity.user_group_member gm
        JOIN ca_identity.user_group g ON g.group_id=gm.group_id AND g.is_active
        JOIN ca_identity.group_menu_access a ON a.group_id=g.group_id AND a.can_view
        JOIN ca_identity.menu m ON m.menu_id=a.menu_id AND m.is_active
        WHERE gm.user_id=%s AND m.route_key='studio_designer' LIMIT 1""",(user,))
    return bool(cur.fetchone())


def links(state):
    for project, work in state.get('projectWorkspaces',{}).items():
        for record in work.get('records',[]):
            if isinstance(record,dict) and record.get('kind')=='meeting' and 'presentationDeck' in record:
                yield project,record.get('id'),record['presentationDeck']


def valid_links(cur,user,state,old,membership):
    existing = {(p,m):ref for p,m,ref in links(old) if isinstance(m,str)}
    for p,m,ref in links(state):
        if not (isinstance(m,str) and isinstance(ref,dict) and set(ref)=={'id','version','name'}
                and uid(ref['id']) and number(ref['version'],1,2147483647) and label(ref['name'])):
            return False
        if existing.get((p,m))==ref:
            continue
        if not membership(cur,user,project=True) or not designer(cur,user):
            return False
        cur.execute("""SELECT 1 FROM ca_studio.presentation_revision
            WHERE deck_id=%s AND revision=%s AND owner_id=%s AND name=%s""",
                    (ref['id'],ref['version'],user,ref['name']))
        if not cur.fetchone():
            return False
    return True


def register(bp,session_user,membership,reply):
    @bp.route('/presentations',methods=['GET','POST'])
    @bp.route('/presentations/<uuid:deck_id>',methods=['GET','PUT'])
    def presentations(deck_id=None):
        user=session_user()
        if not user:
            return reply(401,code='SESSION_REQUIRED')
        write=request.method in ('POST','PUT')
        if write and not valid_csrf():
            return reply(403,code='CSRF_INVALID')
        try:
            with identity_connect(application_name='presentation_designer') as conn, conn.cursor() as cur:
                if write:
                    cur.execute('SET TRANSACTION READ WRITE')
                own=designer(cur,user)
                if not write and deck_id:
                    version=request.args.get('version',type=int)
                    if not number(version,1,2147483647):
                        return reply(400,code='VERSION_REQUIRED')
                    cur.execute("""SELECT name,owner_id FROM ca_studio.presentation_revision
                        WHERE deck_id=%s AND revision=%s""",(deck_id,version))
                    row=cur.fetchone()
                    permitted=row and own and str(row[1])==str(user)
                    meeting=request.args.get('meeting')
                    if row and not permitted and meeting and membership(cur,user,project=True):
                        cur.execute("SELECT state FROM ca_ea.workspace WHERE id='enterprise'")
                        work=cur.fetchone()
                        ref=dict(id=str(deck_id),version=version,name=row[0])
                        permitted=work and any(m==meeting and r==ref for _,m,r in links(work[0]))
                    if not permitted:
                        return reply(404,code='DECK_UNAVAILABLE')
                    cur.execute("SELECT slides, filter_settings FROM ca_studio.presentation_revision WHERE deck_id=%s AND revision=%s",
                                (deck_id,version))
                    slides,filters=cur.fetchone()
                    data=dict(id=str(deck_id),name=row[0],version=version,slides=slides)
                    if filters is not None:
                        data['filters']=filters
                    return reply(success=True,data=data)
                if not own:
                    return reply(403,code='DESIGNER_REQUIRED')
                if not write:
                    cur.execute("""SELECT DISTINCT ON (deck_id) deck_id, name, revision, jsonb_array_length(slides),created_at
                        FROM ca_studio.presentation_revision WHERE owner_id=%s ORDER BY deck_id,revision DESC""",(user,))
                    return reply(success=True,data=[dict(id=str(d),name=n,version=v,count=c,updated=t.isoformat())
                        for d,n,v,c,t in sorted(cur.fetchall(),key=lambda r:r[4],reverse=True)])
                request.max_content_length=5*1024*1024
                body=request.get_json(silent=True)
                if not valid_deck(body):
                    return reply(400,code='INVALID_DECK')
                if deck_id:
                    cur.execute("SELECT max(revision) FROM ca_studio.presentation_revision WHERE deck_id=%s AND owner_id=%s",
                                (deck_id,user))
                    if cur.fetchone()[0]!=body['version']:
                        return reply(409,code='VERSION_CONFLICT')
                elif body['version']!=0:
                    return reply(400,code='INVALID_DECK')
                deck_id=deck_id or uuid4()
                version=body['version']+1
                cur.execute("""INSERT INTO ca_studio.presentation_revision(deck_id,revision,owner_id,name,slides,filter_settings)
                    VALUES (%s,%s,%s,%s,%s,%s)""",(deck_id,version,user,body['name'],Jsonb(body['slides']),
                    Jsonb(body['filters']) if body.get('filters') else None))
                return reply(success=True,data=dict(id=str(deck_id),name=body['name'],version=version))
        except UniqueViolation:
            return reply(409,code='VERSION_CONFLICT')
        except (RuntimeError,Error):
            return reply(503,code='DESIGNER_UNAVAILABLE')
