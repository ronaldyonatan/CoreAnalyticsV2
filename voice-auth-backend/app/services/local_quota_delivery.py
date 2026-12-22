"""Local SaaS only. One verified destination per organization, owner and channel."""
import hashlib
import hmac
import os
import re
import secrets
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from html import escape
from uuid import uuid4

from app.services import data_notifications as alerts

WIB = timezone(timedelta(hours=7))
GIB = 1024**3
CHANNELS = ('email', 'telegram')


def enabled():
    return os.getenv('CORE_LOCAL_QUOTA_ALERTS') == 'YES_LOCAL_ONLY' and alerts.enabled()


def mail_config():
    sender = (os.getenv('CORE_SMTP_FROM') or os.getenv('CORE_SMTP_USERNAME') or '').strip()
    host = os.getenv('CORE_SMTP_HOST', '').strip()
    implicit = os.getenv('CORE_SMTP_USE_SSL','').lower() in ('true','1','yes','on')
    tls = os.getenv('CORE_SMTP_USE_TLS','true').lower() in ('true','1','yes','on')
    return (host, sender, implicit) if host and sender and (tls or implicit) else None


def send_email(destination, subject, text, html):
    config = mail_config()
    if not config:
        return 'CONFIG'
    host, sender, implicit = config
    mail = EmailMessage()
    mail['From'], mail['To'], mail['Subject'] = sender, destination, subject
    mail.set_content(text)
    mail.add_alternative(html, subtype='html')
    context = ssl.create_default_context()
    client = smtplib.SMTP_SSL if implicit else smtplib.SMTP
    port = int(os.getenv('CORE_SMTP_PORT') or ('465' if implicit else '587'))
    submitted = False
    try:
        with client(host, port, timeout=10, **({'context':context} if implicit else {})) as smtp:
            if not implicit:
                smtp.starttls(context=context)
            if os.getenv('CORE_SMTP_USERNAME') and os.getenv('CORE_SMTP_PASSWORD'):
                smtp.login(os.environ['CORE_SMTP_USERNAME'],os.environ['CORE_SMTP_PASSWORD'])
            submitted = True
            smtp.send_message(mail, to_addrs=[destination])
            return None
    except smtplib.SMTPRecipientsRefused:
        return 'RECIPIENT'
    except smtplib.SMTPResponseException as exc:
        return 'TEMP' if 400<=exc.smtp_code<500 else 'CONFIG'
    except (OSError,smtplib.SMTPException):
        return 'UNKNOWN' if submitted else 'TEMP'


def transmit(channel, destination, bot, message):
    subject, text, html, telegram = message
    if channel=='email':
        return send_email(destination, subject, text, html)
    return alerts.send(*bot, int(destination), telegram)


def settings(db, org, actor, email):
    bot = db.execute('SELECT username,version FROM ca_studio.alert_bot').fetchone()
    result = {'email':dict(available=bool(mail_config()),target=email),
              'telegram':dict(available=bool(bot),bot=bot[0] if bot else None)}
    rows = db.execute("""SELECT channel,destination,bot_version,verified,
        challenge IS NOT NULL AND guesses<5 AND requested_at>now()-interval '10 minutes',
        outcome,last_at FROM ca_saas.quota_channel WHERE org_id=%s AND account_id=%s""",(org,actor))
    for channel,dest,version,verified,pending,outcome,last_at in rows:
        if channel=='telegram':
            if not bot or version!=bot[1]:
                continue
            result[channel]['target']='••••'+dest[-4:]
        elif dest!=email:
            continue
        result[channel].update(verified=verified,pending=pending,outcome=outcome,
                               lastAt=last_at.isoformat() if last_at else None)
    return result


def change(db, org, actor, email, body):
    # Called only after the active Owner session, slug and actor are verified.
    channel, op = body.get('channel'),body.get('op')
    if op=='status':
        return None
    if channel not in CHANNELS or op not in ('request','verify','disconnect'):
        return 'INVALID'
    key = (org,actor,channel)
    if op=='disconnect':
        db.execute('DELETE FROM ca_saas.quota_channel WHERE org_id=%s AND account_id=%s AND channel=%s',key)
        return None
    bot = None
    if channel=='telegram':
        bot = db.execute('SELECT version,secret FROM ca_studio.alert_bot FOR SHARE').fetchone()
        if not bot:
            return 'CONFIG'
    elif not mail_config():
        return 'CONFIG'
    version = bot[0] if bot else None
    row = db.execute("""SELECT destination,bot_version,verified,challenge,
        guesses<5 AND requested_at>now()-interval '10 minutes' FROM ca_saas.quota_channel
        WHERE org_id=%s AND account_id=%s AND channel=%s FOR UPDATE""",key).fetchone()
    current = row and row[1]==version and (channel!='email' or email==row[0])
    def digest(address,code):
        return alerts.challenge(f'quota|{org}|{actor}|{channel}|{address}',version,code)
    if op=='verify':
        code = body.get('code')
        if (not current or row[2] or not row[3] or not row[4] or not isinstance(code,str)
                or not re.fullmatch('[0-9]{6}',code)):
            return 'INVALID_CODE'
        match = hmac.compare_digest(row[3],digest(row[0],code))
        db.execute("""UPDATE ca_saas.quota_channel SET verified=%s, guesses=guesses+1,
            challenge=CASE WHEN %s OR guesses>=4 THEN NULL ELSE challenge END
            WHERE org_id=%s AND account_id=%s AND channel=%s""",(match,match,*key))
        return None if match else 'INVALID_CODE'
    if current and row[2]:
        return 'CONNECTED'
    dest = email if channel=='email' else body.get('chat')
    if channel=='telegram' and (not isinstance(dest,str) or not re.fullmatch('[1-9][0-9]{3,15}',dest)):
        return 'INVALID_CHAT'
    if channel=='email' and not re.fullmatch(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+",dest):
        return 'INVALID_EMAIL'
    for item in (f'actor:{actor}',f'target:{dest}'):
        if not db.execute("""INSERT INTO ca_saas.quota_code_limit AS l(key_hash) VALUES(%s)
            ON CONFLICT(key_hash) DO UPDATE SET requested_at=now()
            WHERE l.requested_at<=now()-interval '60 seconds' RETURNING 1""",
            (hashlib.sha256((channel+item).encode()).digest(),)).fetchone():
            return 'WAIT'
    code=f'{secrets.randbelow(1000000):06}'
    text=f'Kode verifikasi notifikasi kuota CoreAnalytics Anda adalah {code}. Berlaku 10 menit. Jangan bagikan kode ini. Abaikan jika Anda tidak memintanya.'
    error=transmit(channel,dest,bot,('Verifikasi notifikasi kuota CoreAnalytics',text,
        f'<p>{escape(text)}</p>',text.replace(code,f'<code>{code}</code>')))
    if error:
        return 'SEND_FAILED'
    db.execute("""INSERT INTO ca_saas.quota_channel AS c(org_id,account_id,channel,destination,bot_version,challenge)
        VALUES(%s,%s,%s,%s,%s,%s) ON CONFLICT(org_id,account_id,channel) DO UPDATE SET
        destination=excluded.destination,bot_version=excluded.bot_version,challenge=excluded.challenge,
        requested_at=now(),verified=false,guesses=0,seat_level=0,storage_level=0,claim=NULL,claimed_at=NULL,
        outcome=NULL,last_at=NULL,failures=0,retry_at=NULL""",(*key,dest,version,digest(dest,code)))
    return None


def level(value, capacity):
    if value is None:
        return None
    return 100 if value>=capacity else 80 if value*5>=capacity*4 else 0


def render(name, plan, metrics, now):
    name=' '.join(name.split())
    full=any(item[1]>=item[2] for item in metrics)
    headline='Kuota penuh' if full else 'Kuota mendekati batas'
    symbol='🔴' if full else '🟠'
    title=f'{symbol} {headline}'
    subject=f'CoreAnalytics · {headline} · {name}'
    stamp=now.astimezone(WIB).strftime('%d/%m/%Y · %H.%M WIB')
    telegram=[f'<b>{title}</b>',f'{escape(name)} · {escape(plan)}','']
    plain=[title,f'{name} · {plan}','']
    cards=[]
    for label,value,capacity in metrics:
        percent=value*100//capacity
        color='#ef696e' if percent>=100 else '#f7b953'
        if label=='Storage':
            detail=f'{value/GIB:.2f} / {capacity//GIB} GiB'.replace('.',',')
        else:
            detail=f'{value} / {capacity} anggota'
        bar='▰'*min(percent//10,10)+'▱'*max(0,10-percent//10)
        telegram += [f'<b>{label} · {percent}%</b>',f'<code>{bar}</code>  {detail}','']
        plain.append(f'{label} · {percent}% · {detail}')
        cards.append(f"""<div style="margin:20px 0"><strong>{label} · {percent}%</strong>
            <div style="margin:8px 0;background:#28435c;height:9px;border-radius:6px">
            <div style="background:{color};width:{min(100,percent)}%;height:9px;border-radius:6px"></div></div>
            {detail}</div>""")
    guidance=[]
    if any(v>=c for k,v,c in metrics if k=='Pengguna'):
        guidance.append('Penambahan anggota baru dibatasi.')
    if any(v>=c for k,v,c in metrics if k=='Storage'):
        guidance.append('Publikasi data baru dibatasi. Data lama tetap tersedia.')
    guidance.append('Buka Lobby → Organisasi Saya untuk melihat pemakaian. Hubungi admin platform untuk menambah kuota.')
    note=' '.join(guidance)
    footer='CoreAnalytics · '+stamp
    html=f"""<div style="max-width:520px;background:#0c2035;color:#eefaff;font:15px/1.5 Arial,sans-serif;padding:24px;border-radius:14px">
        <b style="color:#89e0ff;letter-spacing:2px">COREANALYTICS</b>
        <h2>{title}</h2>{escape(name)} · {escape(plan)}
        {''.join(cards)}<p>{note}</p><small style="color:#bdd6eb">{footer}</small></div>"""
    return subject,'\n'.join(plain+['',note,footer]),html,'\n'.join(telegram+[note,'',f'<i>{footer}</i>'])


def storage_bytes(usage):
    keys=('database','parquet','audit')
    if not usage or any(usage.get(k) is None for k in keys):
        return None
    return sum(usage[k] for k in keys)


def claim(db, key):
    # Revalidate current membership, address and bot version at dispatch time.
    row=db.execute("""SELECT c.destination,b.version,b.secret,c.seat_level,c.storage_level,
        c.failures,c.retry_at<=now(),o.name,coalesce(o.plan,'Trial'),o.members,coalesce(o.seats,5),
        coalesce(o.gib,10),CASE WHEN (SELECT sampled_at FROM ca_saas.platform_resources)
        >=now()-interval '3 minutes' THEN o.usage END, now()
        FROM ca_saas.quota_channel c
        JOIN ca_saas.membership m USING(org_id,account_id)
        JOIN ca_saas.account a ON a.id=c.account_id
        JOIN ca_saas.platform_overview o ON o.id=c.org_id
        LEFT JOIN ca_studio.alert_bot b ON b.version=c.bot_version
        WHERE c.org_id=%s AND c.account_id=%s AND c.channel=%s AND c.verified
          AND m.enabled AND m.role='Owner' AND c.claim IS NULL
          AND ((c.channel='email' AND c.destination=a.email) OR
               (c.channel='telegram' AND b.version IS NOT NULL))
        FOR UPDATE OF c SKIP LOCKED""",key).fetchone()
    if not row:
        return None
    dest,version,secret,old_seats,old_storage,failures,retry,name,plan,members,seats,gib,usage,now=row
    size=storage_bytes(usage)
    metrics=[('Pengguna',members,seats),('Storage',size,gib*GIB)]
    previous=(old_seats,old_storage)
    levels=[level(v,c) for _,v,c in metrics]
    # A missing measurement is not a recovery. A drop from 100 to 80 re-arms
    # the next full alert without sending another warning on the way down.
    current=[old if new is None else new for old,new in zip(previous,levels)]
    rising=any(new>old for new,old in zip(current,previous))
    active=[item for item,stage in zip(metrics,levels) if stage]
    if not rising and not (retry and active):
        if current!=list(previous):
            db.execute("""UPDATE ca_saas.quota_channel SET seat_level=%s,storage_level=%s,
                retry_at=CASE WHEN %s THEN retry_at END,failures=CASE WHEN %s THEN failures ELSE 0 END
                WHERE org_id=%s AND account_id=%s AND channel=%s""",(*current,any(current),any(current),*key))
        return None
    claim_id=uuid4()
    db.execute("""UPDATE ca_saas.quota_channel SET seat_level=%s,storage_level=%s,claim=%s,
        claimed_at=now(),retry_at=NULL WHERE org_id=%s AND account_id=%s AND channel=%s""",
        (*current,claim_id,*key))
    return claim_id,dest,(version,secret),render(name,plan,active,now),0 if rising else failures


def deliver(key):
    # Commit the claim first. A crash or ambiguous transport failure must not
    # cause a duplicate message on restart.
    with alerts.connect() as db:
        db.execute('SET TRANSACTION READ WRITE')
        job=claim(db,key)
    if not job:
        return
    claim_id,dest,bot,content,failures=job
    try:
        error=transmit(key[2],dest,bot,content)
    except Exception:
        error='UNKNOWN'
    outcome='sent'
    retry=None
    if error:
        failures+=1
        if error in ('TEMP','DNS','LIMIT','TLS') and failures<=3:
            retry=(1,5,15)[failures-1]
            outcome='retry'
        elif error in ('SERVICE','NETWORK','TIMEOUT','UNKNOWN'):
            outcome='unknown'
        else:
            outcome='failed'
    with alerts.connect() as db:
        db.execute('SET TRANSACTION READ WRITE')
        db.execute("""UPDATE ca_saas.quota_channel SET claim=NULL,claimed_at=NULL,last_at=now(),
            outcome=%s,failures=%s,retry_at=now()+%s::integer*interval '1 minute'
            WHERE org_id=%s AND account_id=%s AND channel=%s AND claim=%s""",
            (outcome,failures if error else 0,retry,*key,claim_id))


def poll():
    if not enabled():
        return
    with alerts.connect() as db:
        db.execute('SET TRANSACTION READ WRITE')
        db.execute("DELETE FROM ca_saas.quota_code_limit WHERE requested_at<now()-interval '1 hour'")
        db.execute("""UPDATE ca_saas.quota_channel SET outcome='unknown',last_at=claimed_at,claim=NULL
            WHERE claim IS NOT NULL AND claimed_at<now()-interval '5 minutes'""")
        keys=db.execute("""SELECT org_id,account_id,channel FROM ca_saas.quota_channel
                           WHERE verified AND claim IS NULL ORDER BY org_id,account_id,channel""").fetchall()
    for key in keys:
        try:
            deliver(key)
        except Exception:
            print('Quota delivery unavailable',flush=True)
