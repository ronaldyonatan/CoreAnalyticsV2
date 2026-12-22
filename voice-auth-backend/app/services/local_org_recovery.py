"""Organization work-email recovery for the local unified login."""
import hashlib
import hmac
import re
import secrets

from flask import jsonify
from app.services import local_quota_delivery as delivery
from app.services.password_service import hash_password, validate_password_policy


def recover(db, action, body):
    email = body.get('identifier')
    if not isinstance(email, str) or len(email)>160:
        return jsonify(success=False),400
    email = email.strip().lower()
    if not re.fullmatch(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+",email):
        return jsonify(success=False),400
    actor = db.execute("SELECT id FROM ca_saas.account WHERE email=%s FOR UPDATE",(email,)).fetchone()
    if action=='recovery-request':
        if not actor:
            return jsonify(success=True)
        code=f'{secrets.randbelow(1000000):06}'
        challenge=delivery.alerts.challenge('organization-recovery',actor[0],code)
        allowed=db.execute("""INSERT INTO ca_saas.account_recovery AS r(account_id,challenge,expires_at)
            VALUES (%s,%s,now()+interval '10 minutes')
            ON CONFLICT(account_id) DO UPDATE SET challenge=excluded.challenge,
                requested_at=now(),guesses=0,token_hash=NULL,expires_at=excluded.expires_at
            WHERE r.requested_at<=now()-interval '45 seconds' RETURNING 1""",(actor[0],challenge)).fetchone()
        if allowed:
            text=f'Kode pemulihan akun organisasi CoreAnalytics Anda adalah {code}. Berlaku 10 menit. Jangan bagikan kode ini. Abaikan jika Anda tidak memintanya.'
            if delivery.send_email(email,'CoreAnalytics · Pemulihan akun organisasi',text,f'<p>{text}</p>'):
                print('Local organization recovery mail unavailable',flush=True)
        return jsonify(success=True)
    invalid=jsonify(success=False),400
    if not actor:
        return invalid
    row=db.execute("""SELECT challenge,token_hash FROM ca_saas.account_recovery
        WHERE account_id=%s AND expires_at>now() AND guesses<5 FOR UPDATE""",actor).fetchone()
    if not row:
        return invalid
    if action=='recovery-verify':
        code=body.get('code')
        if not row[0] or not isinstance(code,str) or not re.fullmatch('[0-9]{6}',code):
            return invalid
        if not hmac.compare_digest(row[0],delivery.alerts.challenge('organization-recovery',actor[0],code)):
            db.execute('UPDATE ca_saas.account_recovery SET guesses=guesses+1 WHERE account_id=%s',actor)
            return invalid
        token=secrets.token_urlsafe(32)
        db.execute("""UPDATE ca_saas.account_recovery SET challenge=NULL, token_hash=%s,
            expires_at=now()+interval '5 minutes' WHERE account_id=%s""",
            (hashlib.sha256(token.encode()).digest(),actor[0]))
        return jsonify(success=True,reset_token=token)
    token=body.get('reset_token')
    if action!='recovery-reset' or not row[1] or not isinstance(token,str) or not hmac.compare_digest(
            row[1],hashlib.sha256(token.encode()).digest()):
        return invalid
    password=body.get('new_password')
    if not isinstance(password,str) or not 8<=len(password)<=128 or not validate_password_policy(password)[0]:
        return jsonify(success=False,message='Use 8–128 characters with uppercase, lowercase, number and symbol.'),400
    db.execute('UPDATE ca_saas.account SET password_hash=%s, temporary_until=NULL, failures=0, locked_until=NULL WHERE id=%s',
               (hash_password(password),actor[0]))
    db.execute('DELETE FROM ca_saas.login_session WHERE account_id=%s',actor)
    db.execute('DELETE FROM ca_saas.account_recovery WHERE account_id=%s',actor)
    return jsonify(success=True)
