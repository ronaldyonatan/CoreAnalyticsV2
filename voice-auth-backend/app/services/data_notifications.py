"""Local data alerts. The inbox and sender use the same live, user-scoped findings."""
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import socket
import ssl
import time
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from html import escape, unescape
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from app.services.identity_pg_connection import identity_connect
from app.services import notification_card as cards

ISSUES = {
    'refresh': 'Pembaruan gagal', 'refresh_duplicate': 'Pembaruan gagal akibat kunci ganda',
    'scan': 'Pemeriksaan kualitas gagal', 'empty': 'Dataset aktif kosong',
    'duplicate': 'Kunci ganda', 'identical': 'Baris identik',
    'null_key': 'Nilai kunci kosong', 'null_date': 'Tanggal kosong',
    'stale': 'Usia data melewati batas', 'pending': 'Perubahan historis menunggu review PIC',
    'validation': 'Pemeriksaan historis gagal', 'setup': 'Konfigurasi pemeriksaan gagal',
}

RECOVERIES = {
    'refresh': 'Pembaruan dataset berhasil',
    'refresh_duplicate': 'Pembaruan berhasil setelah kendala kunci ganda',
    'scan': 'Pemeriksaan kualitas berhasil',
    'empty': 'Dataset sudah terisi',
    'duplicate': 'Kunci ganda tidak terdeteksi lagi',
    'identical': 'Baris identik tidak terdeteksi lagi',
    'null_key': 'Nilai kunci kosong tidak terdeteksi lagi',
    'null_date': 'Tanggal kosong tidak terdeteksi lagi',
    'stale': 'Temuan usia data selesai',
    'pending': 'Tinjauan perubahan historis selesai',
    'validation': 'Pemeriksaan historis kembali berjalan',
    'setup': 'Konfigurasi pemeriksaan historis berhasil',
}


def enabled():
    if os.getenv('CORE_DATA_ALERTS') == 'oss':
        return (os.getenv('STUDIO_PARQUET_STORAGE') == 'oss'
                and os.getenv('CORE_PG_POOL_PROFILE') == 'production'
                and os.getenv('CORE_PG_POOL_SERVICE') in ('voice-auth','data-alert-worker'))
    return (os.getenv('CORE_DATA_ALERTS') == 'YES_LOCAL_ONLY'
            and os.getenv('STUDIO_PARQUET_STORAGE') == 'local'
            and os.getenv('CORE_IDENTITY_PG_HOST') == 'postgres-db')


def connect():
    return identity_connect(application_name='local_data_alerts')


def can_configure(db, actor):
    return db.execute("""SELECT EXISTS(SELECT FROM ca_identity.user_group_member ug
        JOIN ca_identity.user_account u ON u.user_id=ug.user_id AND u.is_active AND NOT u.is_locked
        JOIN ca_identity.user_group g ON ug.group_id=g.group_id AND g.is_active
        JOIN ca_identity.group_menu_access gm ON gm.group_id=g.group_id AND gm.can_view
        JOIN ca_identity.menu m ON m.menu_id=gm.menu_id AND m.is_active
        WHERE ug.user_id=%s AND m.menu_code='GROUP_MANAGEMENT')""", (actor,)).fetchone()[0]


WIB = timezone(timedelta(hours=7))


def snapshot(db, actor, coverage=False):
    from app.routes.c1_studio_native_preview_api import _key
    epoch, nonce = int(time.time()), uuid.uuid4()
    message = f'{actor}|DATASET|*|{epoch}|{nonce}'
    sig = hmac.new(_key(), message.encode(), hashlib.sha256).hexdigest()
    return db.execute('SELECT ca_studio.data_alert_snapshot(%s,%s,%s,%s,%s)',
                      (actor, epoch, nonce, sig, coverage)).fetchone()[0]


def findings(db, actor):
    return snapshot(db, actor).get('items', [])


def _inbox_items(report, resolved=False):
    # Only the bell gets examples. Keep the source items intact for status and delivery.
    items = report.get('resolved' if resolved else 'items', [])
    demo = report.get('demo')
    if not demo or bool(demo.get('resolvedAt')) != resolved:
        return items
    return items + [
        dict(key=f"demo:{demo['version']}:{category}", datasetId=demo['datasetId'],
             name=demo['name'], time=demo['time'], category=category, kind=kind, demo=True,
             resolvedAt=demo.get('resolvedAt'))
        for category, kind in [('health', 'duplicate'), ('forensics', 'pending')]
    ]


def inbox(db, actor):
    report = snapshot(db, actor, coverage=True)
    items = _inbox_items(report)
    resolved = _inbox_items(report, resolved=True)
    card = cards.summary(report.get('items'), dict(health=True,forensics=True), report.get('coverage'))
    receipts = dict(db.execute("""SELECT event_key,seen_at IS NOT NULL FROM ca_studio.alert_receipt
        WHERE actor=%s AND event_key=ANY(%s::text[])""", (actor, [i['key'] for i in items])).fetchall())
    for item in items:
        item['read'] = receipts.get(item['key'], False)
    row = db.execute("""SELECT b.username,r.verified,right(r.chat_id::text,4),r.health,r.forensics,
        r.last_sent,r.last_error,(r.requested_at>now()-interval '10 minutes' AND r.attempts<5),
        r.daily,r.daily_attempt,r.daily_ok,r.test_at,r.test_ok,r.daily_error,r.test_error,
        r.recovery_sent,r.recovery_error,
        CASE WHEN r.verified AND r.daily AND (r.health OR r.forensics) THEN r.daily_next END,
        r.verified AND r.daily AND (r.health OR r.forensics) AND r.daily_next<now()-interval '5 minutes'
        FROM ca_studio.alert_bot b LEFT JOIN ca_studio.alert_recipient r
        ON r.actor=%s AND r.bot_version=b.version""", (actor,)).fetchone()
    return dict(items=items, resolved=resolved, card=card, asOf=int(time.time()*1000), admin=can_configure(db, actor), telegram=dict(zip(
        ('bot','verified','suffix','health','forensics','sent','error','pending',
         'daily','dailyAttempt','dailyOk','testAt','testOk','dailyError','testError',
         'recoverySent','recoveryError','dailyNext','overdue'),row or ())))


class TelegramFailure(Exception):
    """Only fixed codes are safe to persist. Never store Telegram response text."""


def _photo_body(body):
    boundary = secrets.token_hex(24)
    parts = []
    for key in ('chat_id', 'caption', 'parse_mode'):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{body[key]}\r\n'.encode())
    parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="photo"; filename="coreanalytics.png"'
                  '\r\nContent-Type: image/png\r\n\r\n').encode())
    parts.extend([body['photo'], f'\r\n--{boundary}--\r\n'.encode()])
    return b''.join(parts), 'multipart/form-data; boundary='+boundary


def telegram(token, method, body):
    # Fixed TLS endpoint, no redirects or logging of token-bearing paths or Telegram payloads.
    client = http.client.HTTPSConnection('api.telegram.org', timeout=5)
    try:
        # Retry only before writing anything. A timed-out POST may already have arrived.
        try:
            client.connect()
        except (socket.gaierror, TimeoutError, ConnectionError):
            client.close()
            client.connect()
        photo = method == 'sendPhoto'
        client.sock.settimeout(16 if photo else 7)
        payload, content_type = _photo_body(body) if photo else (json.dumps(body),'application/json')
        client.request('POST', '/bot'+token+'/'+method, payload, {'Content-Type':content_type})
        response = client.getresponse()
        if response.status == 200:
            data = json.loads(response.read(65536))
            if data.get('ok') is True:
                return data['result']
        raise TelegramFailure({400:'REQUEST',401:'TOKEN',403:'FORBIDDEN',404:'TOKEN',
                               429:'LIMIT'}.get(response.status,'SERVICE'))
    except socket.gaierror:
        raise TelegramFailure('DNS') from None
    except ssl.SSLError:
        raise TelegramFailure('TLS') from None
    except TimeoutError:
        raise TelegramFailure('TIMEOUT') from None
    except (OSError, http.client.HTTPException):
        raise TelegramFailure('NETWORK') from None
    except (ValueError, KeyError, AttributeError):
        raise TelegramFailure('SERVICE') from None
    finally:
        client.close()


def vault():
    from app.routes.c1_studio_native_connections_api import _vault_key
    return AESGCM(_vault_key())


def token_for(version, secret):
    return vault().decrypt(secret[:12],secret[12:],b'alert-bot:'+version.bytes).decode()


def send(version, secret, chat, text, photo=None):
    try:
        token = token_for(version, secret)
    except (InvalidTag, ValueError, RuntimeError, OSError, KeyError):
        return 'VAULT'
    try:
        if photo:
            result = telegram(token,'sendPhoto',dict(chat_id=str(chat),caption=text,parse_mode='HTML',photo=photo))
        else:
            result = telegram(token,'sendMessage',dict(chat_id=str(chat),text=text,parse_mode='HTML'))
        if not result:
            return 'SERVICE'
    except TelegramFailure as exc:
        return exc.args[0]
    return None


def challenge(actor, version, code):
    from app.routes.c1_studio_native_preview_api import _key
    return hmac.digest(_key(), f'alert-code|{actor}|{version}|{code}'.encode(), 'sha256')


def change(db, actor, body):
    action = body.get('action')
    if action == 'resolve_demo':
        db.execute("""UPDATE ca_studio.alert_demo SET resolved_at=clock_timestamp()
                      WHERE actor=%s AND resolved_at IS NULL""", (actor,))
        return
    if action in ('reset_demo', 'dismiss_demo'):
        if action == 'dismiss_demo':
            db.execute('DELETE FROM ca_studio.alert_demo WHERE actor=%s', (actor,))
        else:
            db.execute("""UPDATE ca_studio.alert_demo SET created_at=clock_timestamp(),
                          version=gen_random_uuid(),resolved_at=NULL WHERE actor=%s""", (actor,))
        db.execute('DELETE FROM ca_studio.alert_receipt WHERE actor=%s AND event_key LIKE %s',
                   (actor, 'demo:%'))
        return
    if action == 'read':
        keys = body.get('keys')
        if not isinstance(keys,list) or not all(isinstance(k,str) for k in keys):
            return 'INVALID'
        report = snapshot(db, actor, coverage=any(k.startswith('demo:') for k in keys))
        allowed = {item['key'] for item in _inbox_items(report)}.intersection(keys)
        db.execute("""INSERT INTO ca_studio.alert_receipt(actor,event_key,seen_at)
            SELECT %s,unnest(%s::text[]),now() ON CONFLICT(actor,event_key)
            DO UPDATE SET seen_at=now()""", (actor,list(allowed)))
        return
    if action in ('bot','remove_bot'):
        if not can_configure(db, actor):
            return 'FORBIDDEN'
        if action == 'remove_bot':
            db.execute('DELETE FROM ca_studio.alert_bot')
            db.execute('DELETE FROM ca_studio.alert_recipient')
            return
        token = body.get('token')
        if not isinstance(token,str) or not re.fullmatch(r'[0-9]{5,16}:[A-Za-z0-9_-]{25,100}',token):
            return 'INVALID_TOKEN'
        try:
            info = telegram(token,'getMe',{})
        except TelegramFailure:
            return 'BOT_FAILED'
        if not info or not info.get('is_bot') or not re.fullmatch('[a-zA-Z0-9_]{5,32}',info.get('username','')):
            return 'BOT_FAILED'
        version,nonce = uuid.uuid4(),os.urandom(12)
        secret = nonce+vault().encrypt(nonce,token.encode(),b'alert-bot:'+version.bytes)
        db.execute("""INSERT INTO ca_studio.alert_bot(username,secret,version,updated_by)
            VALUES(%s,%s,%s,%s) ON CONFLICT(singleton) DO UPDATE SET username=excluded.username,
            secret=excluded.secret,version=excluded.version,updated_by=excluded.updated_by""",
                   (info['username'],secret,version,actor))
        db.execute('DELETE FROM ca_studio.alert_recipient WHERE bot_version<>%s',(version,))
        return
    if action == 'disconnect':
        db.execute('DELETE FROM ca_studio.alert_recipient WHERE actor=%s',(actor,))
        return
    bot = db.execute('SELECT version,secret FROM ca_studio.alert_bot FOR SHARE').fetchone()
    if not bot:
        return 'NO_BOT'
    version,secret = bot
    if action == 'test':
        row = db.execute("""SELECT chat_id,test_at > now()-interval '30 seconds',now(),
            health,forensics,daily
            FROM ca_studio.alert_recipient WHERE actor=%s AND bot_version=%s AND verified
            FOR UPDATE""", (actor,version)).fetchone()
        if not row:
            return 'UNVERIFIED'
        chat,limited,now,health,forensics,daily = row
        if limited:
            return 'TEST_WAIT'
        topics = dict(health=health,forensics=forensics)
        if any(topics.values()):
            report = latest_report(db,actor)
            error = send_report(version,secret,chat,report.get('items'),topics,now,
                                coverage=report.get('coverage'),preview=True,scheduled=daily)
        else:
            error = send(version,secret,chat,'✅ <b>TES BERHASIL · CoreAnalytics</b>\nPilih topik di Telegram saya untuk menerima laporan.')
        db.execute("""UPDATE ca_studio.alert_recipient SET test_at=now(),test_ok=%s,test_error=%s
            WHERE actor=%s""", (error is None,error,actor))
        return
    if action == 'verify':
        code = body.get('code')
        if not isinstance(code,str) or not re.fullmatch('[0-9]{6}',code):
            return 'INVALID_CODE'
        row = db.execute("""UPDATE ca_studio.alert_recipient SET attempts=attempts+1,daily_next=DEFAULT,
            health_since=clock_timestamp(),forensics_since=clock_timestamp(),
            verified=(challenge=%s),challenge=CASE WHEN challenge=%s THEN NULL ELSE challenge END
            WHERE actor=%s AND bot_version=%s AND NOT verified AND attempts<5
            AND requested_at>now()-interval '10 minutes' RETURNING verified""",
            (challenge(actor,version,code),challenge(actor,version,code),actor,version)).fetchone()
        return None if row and row[0] else 'INVALID_CODE'
    health,forensics = body.get('health'),body.get('forensics')
    daily = body.get('daily')
    if type(health) is not bool or type(forensics) is not bool or (daily is not None and type(daily) is not bool):
        return 'INVALID'
    if action == 'topics':
        if not db.execute("""UPDATE ca_studio.alert_recipient SET health=%s,forensics=%s,
            health_since=CASE WHEN health THEN health_since ELSE clock_timestamp() END,
            forensics_since=CASE WHEN forensics THEN forensics_since ELSE clock_timestamp() END,
            daily=coalesce(%s,daily),daily_next=CASE WHEN daily AND (health OR forensics)
              THEN daily_next ELSE date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '24 hours' END
            WHERE actor=%s AND bot_version=%s AND verified""",(health,forensics,daily,actor,version)).rowcount:
            return 'UNVERIFIED'
        return
    chat = body.get('chat')
    if action!='link' or not isinstance(chat,str) or not re.fullmatch('[1-9][0-9]{3,15}',chat):
        return 'INVALID_CHAT'
    code = f'{secrets.randbelow(1000000):06}'
    row = db.execute("""INSERT INTO ca_studio.alert_recipient AS r(actor,bot_version,chat_id,challenge,health,forensics,daily)
        VALUES(%s,%s,%s,%s,%s,%s,coalesce(%s,true)) ON CONFLICT(actor) DO UPDATE SET chat_id=excluded.chat_id,
        bot_version=excluded.bot_version,challenge=excluded.challenge,health=excluded.health,
        forensics=excluded.forensics,daily=excluded.daily,requested_at=now(),attempts=0
        WHERE NOT r.verified AND r.requested_at<now()-interval '1 minute' RETURNING actor""",
        (actor,version,int(chat),challenge(actor,version,code),health,forensics,daily)).fetchone()
    if not row:
        return 'WAIT'
    error = send(version,secret,chat,
        f'CoreAnalytics · Kode verifikasi {code}. Berlaku 10 menit. Jangan bagikan kode ini. Abaikan jika Anda tidak meminta.')
    if error:
        db.execute('UPDATE ca_studio.alert_recipient SET attempts=5 WHERE actor=%s',(actor,))
        return 'LINK_FAILED'


def latest_report(db, actor):
    # A failed lookup must never be reported as an all-clear.
    try:
        with db.transaction():
            return snapshot(db,actor,coverage=True)
    except Exception:
        print('Daily alert snapshot unavailable',flush=True)
        return {}


def _dataset_lines(card, items, labels):
    # Use only the actor's live snapshot, limited to topics present in the card.
    for row in card['rows']:
        if not row['count']:
            continue
        grouped = {}
        for item in items:
            if item['category'] != row['topic'] or item.get('demo'):
                continue
            name = ' '.join((item.get('name') or '').split()) or 'Dataset tanpa nama'
            key = (item.get('datasetId'), name)
            grouped.setdefault(key, Counter())[item['kind']] += 1
        if grouped:
            yield f"\n<b>{cards.LABELS[row['topic']]}</b>"
        for (_, name), kinds in grouped.items():
            issues = [labels.get(kind, 'Temuan data') + (f' × {n}' if n > 1 else '')
                      for kind, n in kinds.items()]
            yield f"• <b>{escape(name, quote=False)}</b> — " + ' · '.join(issues)


def _caption(card, items, *, preview=False, immediate=False, scheduled=False):
    state = card['state']
    _, _, title, icon = cards.COLORS[state]
    if card['unavailable']:
        title = 'Status belum tersedia'
    prefix = f"{icon} {title.upper()}"
    if state != 'wait':
        prefix += f" · {card['count']} temuan {'baru' if immediate else 'aktif'}"
    if preview:
        prefix += ' · TES'
    lines = [f'<b>{prefix}</b>']
    lines.extend(_dataset_lines(card, items, ISSUES))
    if card['unavailable']:
        lines.append('Status data tidak dapat diperiksa. Buka Data Studio untuk mengecek kembali.')
    elif card['count']:
        lines.append('\nBuka <b>Lobby → Notifikasi</b> untuk meninjau temuan.')
    elif state=='wait':
        lines.append('Periksa hasil yang belum tersedia di Data Studio.')
    else:
        lines.append('Tidak ada tindakan yang diperlukan.')
    if preview:
        source = 'Production' if os.getenv('CORE_PG_POOL_PROFILE')=='production' else 'Docker lokal'
        lines.append(f'\n<i>Tes notifikasi · {source}'+(' · Jadwal 07.00 WIB' if scheduled else '')+'</i>')
    return '\n'.join(lines)


def send_report(version,secret,chat,items,topics,now,*,coverage=None,preview=False,immediate=False,scheduled=False):
    card = cards.summary(items, topics, coverage, immediate=immediate)
    text = _caption(card,items,preview=preview,immediate=immediate,scheduled=scheduled)
    return _send_card(version,secret,chat,card,text,now,preview=preview,immediate=immediate)


def _message_pages(text, photo):
    # Count UTF-16 units conservatively, including our formatting tags. Keep a
    # dataset and all its issues together. Each dataset name is at most 150 chars.
    def units(value):
        return len(unescape(value).encode('utf-16-le')) // 2

    limit = 1024 if photo else 4096
    if units(text) <= limit:
        yield text
        return
    heading, *lines = text.splitlines()
    page = heading
    topic = ''
    start_topic = False
    titles = {f'<b>{label}</b>' for label in cards.LABELS.values()}
    for line in lines:
        if line in titles:
            topic = line
            start_topic = True
            continue
        if not line:
            topic = ''
        prefix = topic+'\n' if start_topic else ''
        start_topic = False
        addition = '\n'+prefix+line
        if units(page+addition) > limit:
            yield page.rstrip()
            limit = 4096
            page = heading+' · lanjutan\n'+(topic+'\n' if topic else '')+line
        else:
            page += addition
    yield page.rstrip()


def _send_card(version,secret,chat,card,text,now,*,preview=False,immediate=False):
    try:
        photo = cards.render(card,now.astimezone(WIB),preview=preview,immediate=immediate)
    except Exception:
        # Only fall back before transmission. An ambiguous POST result must not trigger a second message.
        print('Notification image unavailable, using text',flush=True)
        photo = None
        text += f"\n<i>CoreAnalytics · {now.astimezone(WIB):%d/%m/%Y %H:%M} WIB</i>"
    for page in _message_pages(text, photo):
        error = send(version,secret,chat,page,photo)
        if error:
            return error
        photo = None
    return None


def _recovery_caption(card, items):
    lines = [f"<b>🟢 SELESAI · {len(items)} temuan</b>"]
    lines.extend(_dataset_lines(card, items, RECOVERIES))
    def stamp(iso):
        return datetime.fromisoformat(iso).astimezone(WIB).strftime('%d/%m/%Y %H.%M')
    if len(items) == 1:
        lines.append(f"\nTerjadi · {stamp(items[0]['time'])} WIB")
        lines.append(f"Selesai · {stamp(items[0]['resolvedAt'])} WIB")
    else:
        latest = max(items, key=lambda i: datetime.fromisoformat(i['resolvedAt']))
        lines.append(f"\nTerakhir selesai · {stamp(latest['resolvedAt'])} WIB")
    remaining = card['remaining']
    lines.append(f"🟠 Masih ada {remaining} temuan aktif." if remaining else "Tidak ada temuan aktif pada topik Anda.")
    lines.append("\n<i>Riwayat 30 hari · Lobby → Notifikasi → Selesai</i>")
    return '\n'.join(lines)


def _deliver_recoveries(db, actor, version, secret, chat, now, resolved, active, topics, since):
    # Only explicit, ACL-filtered resolutions qualify. Neither a missing alert nor
    # a read receipt implies recovery. Demo items exist only in the bell.
    candidates = [i for i in resolved if not i.get('demo') and topics[i['category']]
                  and i['key'] not in active and datetime.fromisoformat(i['resolvedAt']) >= since[i['category']]]
    if not candidates:
        return
    skip = {key for key, in db.execute("""SELECT event_key FROM ca_studio.alert_receipt
        WHERE actor=%s AND event_key=ANY(%s::text[]) AND
        (resolved_sent_at IS NOT NULL OR resolved_retry_after>now())""",
        (actor,[i['key'] for i in candidates]))}
    pending = [i for i in candidates if i['key'] not in skip]
    if not pending:
        return
    card = cards.recovery_summary(pending,active)
    error = _send_card(version,secret,chat,card,_recovery_caption(card,pending),now)
    db.execute("""INSERT INTO ca_studio.alert_receipt(actor,event_key,resolved_sent_at,resolved_retry_after)
        SELECT %s,unnest(%s::text[]),CASE WHEN %s THEN now() END,
            CASE WHEN %s THEN now()+interval '15 minutes' END
        ON CONFLICT(actor,event_key) DO UPDATE SET resolved_sent_at=excluded.resolved_sent_at,
            resolved_retry_after=excluded.resolved_retry_after""",
        (actor,[i['key'] for i in pending],error is None,error is not None))
    db.execute("""UPDATE ca_studio.alert_recipient SET recovery_error=%s,
        recovery_sent=CASE WHEN %s THEN now() ELSE recovery_sent END WHERE actor=%s""",
        (error,error is None,actor))


def deliver(db, actor):
    # A locked recipient ensures simultaneous worker ticks cannot send the same scheduled report.
    row = db.execute("""SELECT b.version,b.secret,r.chat_id,r.health,r.forensics,now(),r.health_since,r.forensics_since,
        r.daily AND r.daily_next<=now() AND (r.daily_ok IS DISTINCT FROM false
            OR r.daily_attempt<=now()-interval '15 minutes')
        FROM ca_studio.alert_recipient r JOIN ca_studio.alert_bot b ON b.version=r.bot_version
        JOIN ca_identity.user_account u ON u.user_id=r.actor AND u.is_active AND NOT u.is_locked
        WHERE r.actor=%s AND r.verified AND (r.health OR r.forensics)
        FOR UPDATE OF r SKIP LOCKED""",(actor,)).fetchone()
    if not row:
        return
    version,secret,chat,health,forensics,now,health_since,forensics_since,daily = row
    topics = dict(health=health,forensics=forensics)
    report = latest_report(db,actor) if daily else snapshot(db,actor,coverage=True)
    active = {i['key']:i for i in report.get('items',[]) if topics[i['category']]}
    if 'items' in report and report.get('resolved'):
        _deliver_recoveries(db,actor,version,secret,chat,now,report['resolved'],active,topics,
                            dict(health=health_since,forensics=forensics_since))
    if not daily and not active:
        return
    skip = db.execute("""SELECT event_key FROM ca_studio.alert_receipt
        WHERE actor=%s AND event_key=ANY(%s::text[]) AND (sent_at IS NOT NULL OR retry_after>now())""",
        (actor,list(active))).fetchall()
    fresh = active.keys() - {k for k, in skip}
    if daily:
        local = now.astimezone(WIB)
        error = send_report(version,secret,chat,report.get('items'),topics,local,coverage=report.get('coverage'))
        ok = error is None
        # Always advance from today's slot, even when recovering from downtime.
        next_slot = local.replace(hour=7,minute=0,second=0,microsecond=0)
        if next_slot <= local:
            next_slot += timedelta(days=1)
        db.execute("""UPDATE ca_studio.alert_recipient SET daily_attempt=now(),daily_ok=%s,daily_error=%s,
            daily_next=CASE WHEN %s THEN %s ELSE daily_next END WHERE actor=%s""",
            (ok,error,ok,next_slot,actor))
        if not fresh:
            return
    elif fresh:
        ok = send_report(version,secret,chat,[i for k,i in active.items() if k in fresh],
                         topics,now,immediate=True) is None
    else:
        return
    db.execute("""INSERT INTO ca_studio.alert_receipt(actor,event_key,sent_at,retry_after)
        SELECT %s,unnest(%s::text[]),CASE WHEN %s THEN now() END,now()+interval '15 minutes'
        ON CONFLICT(actor,event_key) DO UPDATE SET sent_at=excluded.sent_at,retry_after=excluded.retry_after""",
        (actor,list(fresh),ok))
    db.execute("""UPDATE ca_studio.alert_recipient SET last_error=CASE WHEN NOT %s THEN now() END,
        last_sent=CASE WHEN %s THEN now() ELSE last_sent END WHERE actor=%s""",(ok,ok,actor))


def run():
    if not enabled():
        raise SystemExit('Local notifications disabled')
    while True:
        try:
            with connect() as db:
                db.execute('SET TRANSACTION READ WRITE')
                db.execute('SELECT ca_studio.maintain_alert_history()')
        except Exception:
            print('Alert history maintenance unavailable',flush=True)
        try:
            with connect() as db:
                actors=db.execute("""SELECT actor FROM ca_studio.alert_recipient
                    WHERE verified AND (health OR forensics)""").fetchall()
            for actor, in actors:
                try:
                    with connect() as db:
                        db.execute('SET TRANSACTION READ WRITE')
                        deliver(db,actor)
                except Exception:
                    print('Alert delivery unavailable',flush=True)
        except Exception:
            print('Alert polling unavailable',flush=True)
        if os.getenv('CORE_LOCAL_QUOTA_ALERTS') == 'YES_LOCAL_ONLY':
            try:
                from app.services.local_quota_delivery import poll
                poll()
            except Exception:
                print('Quota polling unavailable',flush=True)
        time.sleep(60)


if __name__ == '__main__':
    run()
