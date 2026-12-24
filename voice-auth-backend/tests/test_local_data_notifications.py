"""Run inside the Docker Desktop alert worker with unittest. No live Telegram traffic."""
import os
import re
import secrets
import unittest
import uuid
from datetime import datetime,timezone,timedelta
from unittest.mock import patch


@unittest.skipUnless(os.getenv('CORE_DATA_ALERTS')=='YES_LOCAL_ONLY'
                     and os.getenv('CORE_IDENTITY_PG_HOST')=='postgres-db','Docker local only')
class NotificationTest(unittest.TestCase):
    def test_recovery_delivery(self):
        from app.services import data_notifications as a
        with a.connect() as db, patch.object(a,'telegram',return_value={'message_id':1}) as transport, \
             patch.object(a,'token_for',return_value='dummy'), patch.object(a,'snapshot') as snapshot:
            db.execute('SET TRANSACTION READ WRITE')
            try:
                actor=db.execute('SELECT user_id FROM ca_identity.user_account WHERE is_active AND NOT is_locked LIMIT 1').fetchone()[0]
                db.execute("""INSERT INTO ca_studio.alert_bot(username,secret,updated_by)
                    VALUES ('TestBot',%s,%s) ON CONFLICT DO NOTHING""",(b'test',actor))
                db.execute("""INSERT INTO ca_studio.alert_recipient(actor,bot_version,chat_id,verified,health,forensics,daily)
                    SELECT %s,version,1234567,true,true,true,false FROM ca_studio.alert_bot
                    ON CONFLICT(actor) DO UPDATE SET verified=true,bot_version=excluded.bot_version,
                    chat_id=1234567,health=true,forensics=true,daily=false,health_since=now(),forensics_since=now()""",(actor,))
                now=db.execute('SELECT now()').fetchone()[0]
                def issue(topic,kind,offset=0):
                    return dict(key=str(uuid.uuid4()),name='DailyTrackingQuery' if topic=='health' else 'Revenue',
                                category=topic,kind=kind,detail='PRIVATE',
                                time=(now-timedelta(hours=3)).isoformat(),
                                resolvedAt=(now+timedelta(seconds=offset)).isoformat())
                health=issue('health','duplicate')
                pending=issue('forensics','pending')
                other=issue('health','empty')
                del other['resolvedAt']
                snapshot.return_value=dict(items=[dict(health, resolvedAt=None),other])
                a.deliver(db,actor)
                self.assertEqual(transport.call_count,1)
                transport.reset_mock()
                a.change(db,actor,dict(action='read',keys=[health['key']]))
                snapshot.return_value=dict(items=[other],resolved=[health,issue('health','stale',-1),
                    dict(issue('health','scan'),demo=True)])
                a.deliver(db,actor)
                a.deliver(db,actor)
                transport.assert_called_once()
                self.assertEqual(transport.call_args.args[1],'sendPhoto')
                body=transport.call_args.args[2]
                self.assertTrue(body['photo'].startswith(b'\x89PNG'))
                self.assertIn('SELESAI · 1 temuan',body['caption'])
                self.assertIn('Kunci ganda',body['caption'])
                self.assertIn('DailyTrackingQuery',body['caption'])
                self.assertIn('1 temuan aktif',body['caption'])
                self.assertIn(now.astimezone(a.WIB).strftime('%d/%m/%Y %H.%M WIB'),body['caption'])
                self.assertNotIn('PRIVATE',body['caption'])
                self.assertTrue(db.execute("""SELECT seen_at IS NOT NULL AND sent_at IS NOT NULL
                    AND resolved_sent_at IS NOT NULL FROM ca_studio.alert_receipt WHERE actor=%s AND event_key=%s""",
                    (actor,health['key'])).fetchone()[0])
                transport.reset_mock()
                snapshot.return_value=dict(items=[],resolved=[pending])
                transport.side_effect=a.TelegramFailure('LIMIT')
                a.deliver(db,actor)
                a.deliver(db,actor)
                transport.assert_called_once()
                self.assertEqual(a.inbox(db,actor)['telegram']['recoveryError'],'LIMIT')
                db.execute('UPDATE ca_studio.alert_receipt SET resolved_retry_after=now() WHERE actor=%s AND event_key=%s',
                           (actor,pending['key']))
                transport.side_effect=None
                with patch.object(a.cards,'render',side_effect=RuntimeError('No renderer')):
                    a.deliver(db,actor)
                a.deliver(db,actor)
                self.assertEqual(transport.call_count,2)
                self.assertIn('Data Forensics',transport.call_args.args[2]['text'])
                self.assertIn('Revenue',transport.call_args.args[2]['text'])
                self.assertIsNone(a.inbox(db,actor)['telegram']['recoveryError'])
                transport.reset_mock()
                a.change(db,actor,dict(action='topics',health=True,forensics=False,daily=True))
                snapshot.return_value=dict(items=[],resolved=[issue('forensics','validation')])
                a.deliver(db,actor)
                a.change(db,actor,dict(action='topics',health=True,forensics=True,daily=True))
                a.deliver(db,actor)
                transport.assert_not_called()
                db.execute('UPDATE ca_studio.alert_recipient SET daily_next=now() WHERE actor=%s',(actor,))
                snapshot.return_value=dict(items=[],resolved=[issue('health','scan'),issue('forensics','validation',60)])
                a.deliver(db,actor)
                a.deliver(db,actor)
                self.assertEqual(transport.call_count,2)
                captions=[call.args[2]['caption'] for call in transport.call_args_list]
                self.assertEqual(sum('SELESAI · 2 temuan' in c for c in captions),1)
                self.assertEqual(sum('DailyTrackingQuery' in c and 'Revenue' in c for c in captions),1)
                self.assertTrue(a.inbox(db,actor)['telegram']['dailyOk'])
            finally:
                db.rollback()

    def test_test_message_environment(self):
        from app.services import data_notifications as a
        card=a.cards.summary([],dict(health=True,forensics=True))
        for profile,label in [('local','Docker lokal'),('production','Production')]:
            with patch.dict(os.environ, CORE_PG_POOL_PROFILE=profile):
                text=a._caption(card,[],preview=True,scheduled=True)
                self.assertIn(f'Tes notifikasi · {label} · Jadwal 07.00 WIB',text)
                self.assertNotIn('Tes notifikasi',a._caption(card,[]))

    def test_digest(self):
        from app.services import data_notifications as a
        morning=datetime(2026,12,22,tzinfo=timezone.utc)
        topics=dict(health=True,forensics=True)
        coverage=dict(health=dict(total=2,complete=2),forensics=dict(total=1,complete=1))
        def render(items,**kwargs):
            card=a.cards.summary(items,topics,coverage,immediate=kwargs.get('immediate',False))
            image=a.cards.render(card,morning.astimezone(a.WIB),**kwargs)
            self.assertTrue(image.startswith(b'\x89PNG\r\n\x1a\n'))
            return a._caption(card,items,**kwargs)
        self.assertIn('🟢 AMAN',render([]).splitlines()[0])
        self.assertIn('TES',render([],preview=True).splitlines()[0])
        self.assertNotIn('TES',render([]))
        self.assertIn('🟡 STATUS BELUM TERSEDIA',render(None))
        pending=dict(category='forensics',kind='pending',name='<secret>')
        failed=dict(category='health',kind='refresh')
        self.assertIn('🟠 PERLU DITINJAU',render([pending]))
        self.assertIn('🔴 ADA KEGAGALAN · 2 temuan aktif',render([pending,failed]))
        self.assertNotIn('<secret>',render([pending]))
        self.assertIn('&lt;secret&gt;',render([pending]))
        self.assertIn('1 temuan baru',render([failed],immediate=True))
        topics['health']=False
        self.assertNotIn('Data Health',render([failed]))
        coverage['forensics']['complete']=0
        self.assertIn('🟡 BELUM LENGKAP',render([]))

    def test_named_dataset_pages(self):
        from app.services import data_notifications as a
        now=datetime.now(timezone.utc)
        topics=dict(health=True,forensics=False)
        health=dict(datasetId='one',name='Sales & <East>\nQ1',category='health',kind='duplicate',
                    key='never-print-id',detail='never-print-rows',time=now.isoformat(),resolvedAt=now.isoformat())
        items=[health,dict(health,kind='null_date'),dict(health,category='forensics',name='Other topic',kind='pending')]
        card=a.cards.summary(items,topics)
        for mode in ({},{'immediate':True},{'preview':True}):
            text=a._caption(card,items,**mode)
            self.assertEqual(text.count('Sales &amp; &lt;East&gt; Q1'),1)
            self.assertIn('Kunci ganda',text)
            self.assertIn('Tanggal kosong',text)
            self.assertNotIn('Other topic',text)
            self.assertNotIn('never-print',text)
        large=[dict(health,datasetId=str(i),name=f'Branch-{i:03} '+('📊&<'*45)) for i in range(60)]
        for text in (a._caption(a.cards.summary(large,topics),large),
                     a._recovery_caption(a.cards.recovery_summary(large,[]),large)):
            pages=list(a._message_pages(text,True))
            self.assertGreater(len(pages),2)
            for i,page in enumerate(pages):
                self.assertLessEqual(len(a.unescape(page).encode('utf-16-le'))//2,4096 if i else 1024)
                self.assertEqual(page.count('<b>'),page.count('</b>'))
                if 'Branch-' in page:
                    self.assertIn('Data Health',page)
            for i in range(60):
                self.assertEqual(''.join(pages).count(f'Branch-{i:03} '),1)
            with patch.object(a,'send',return_value=None) as sender,patch.object(a.cards,'render',return_value=b'png'):
                self.assertIsNone(a._send_card(None,None,None,card,text,now))
                self.assertEqual([call.args[3] for call in sender.call_args_list],pages)
                self.assertEqual(sum(bool(call.args[4]) for call in sender.call_args_list),1)

    def test_delivery_diagnostics(self):
        from app.services import data_notifications as a
        with patch.object(a.http.client,'HTTPSConnection') as https, patch.object(a,'token_for',return_value='dummy'):
            connection=https.return_value
            connection.connect.side_effect=[a.socket.gaierror(),None]
            response=connection.getresponse.return_value
            response.status=200
            response.read.return_value=b'{"ok":true,"result":{"message_id":1}}'
            self.assertIsNone(a.send(None,None,12345,'test'))
            self.assertEqual(connection.connect.call_count,2)
            connection.request.assert_called_once()
            connection.connect.side_effect=a.socket.gaierror()
            self.assertEqual(a.send(None,None,12345,'test'),'DNS')
            connection.request.assert_called_once()
            connection.connect.side_effect=None
            for status,expected in [(401,'TOKEN'),(403,'FORBIDDEN'),(429,'LIMIT'),(503,'SERVICE')]:
                response.status=status
                self.assertEqual(a.send(None,None,12345,'test'),expected)
            connection.request.reset_mock()
            connection.getresponse.side_effect=TimeoutError()
            self.assertEqual(a.send(None,None,12345,'test'),'TIMEOUT')
            connection.request.assert_called_once()

    def test_telegram_and_read_state(self):
        from app.services import data_notifications as a
        from flask import Flask
        from app.routes import data_notifications_api as api
        app=Flask(__name__)
        app.register_blueprint(api.notifications_bp)
        client=app.test_client()
        url='/api/studio/notifications'
        self.assertEqual(client.get(url).status_code,401)
        client.set_cookie('core_session','pg.test')
        with patch.object(api,'current_session',return_value={'user_id':str(uuid.uuid4())}):
            self.assertEqual(client.post(url,json={'action':'bot'}).status_code,403)
        with a.connect() as db, patch.object(a,'telegram') as transport:
            db.execute('SET TRANSACTION READ WRITE')
            try:
                users=[row[0] for row in db.execute('SELECT user_id FROM ca_identity.user_account WHERE is_active AND NOT is_locked')]
                admin=next(u for u in users if a.can_configure(db,u))
                actor=next(u for u in users if not a.can_configure(db,u))
                token='123456789:'+secrets.token_urlsafe()
                setup=dict(action='bot',token=token)
                self.assertEqual(a.change(db,actor,setup),'FORBIDDEN')
                transport.assert_not_called()
                transport.return_value={'username':'LocalTestBot','is_bot':True}
                self.assertIsNone(a.change(db,admin,setup))
                self.assertNotIn(token,str(a.inbox(db,actor)))
                self.assertNotIn(token.encode(),db.execute('SELECT secret FROM ca_studio.alert_bot').fetchone()[0])
                self.assertIsNone(a.change(db,actor,dict(action='link',chat='123456789',health=True,forensics=False)))
                self.assertEqual(transport.call_args.args[1],'sendMessage')
                code=re.search(r'\d{6}',transport.call_args.args[2]['text'])[0]
                self.assertEqual(a.change(db,actor,dict(action='verify',code='111111' if code!='111111' else '222222')),'INVALID_CODE')
                transport.reset_mock()
                a.deliver(db,actor)
                self.assertEqual(a.change(db,actor,dict(action='test')),'UNVERIFIED')
                transport.assert_not_called()
                self.assertIsNone(a.change(db,actor,dict(action='verify',code=code)))
                initial=a.inbox(db,actor)['telegram']
                self.assertTrue(initial['verified'])
                self.assertEqual(initial['dailyNext'].astimezone(a.WIB).strftime('%H:%M'),'07:00')
                self.assertIn('items',a.snapshot(db,admin,True))
                self.assertIsNone(a.change(db,actor,dict(action='test',chat='999999',text='Override')))
                self.assertEqual(transport.call_args.args[2]['chat_id'],'123456789')
                self.assertEqual(transport.call_args.args[2]['parse_mode'],'HTML')
                self.assertEqual(transport.call_args.args[1],'sendPhoto')
                payload,content_type=a._photo_body(transport.call_args.args[2])
                self.assertIn('multipart/form-data',content_type)
                self.assertIn(b'name="photo"',payload)
                self.assertIn(b'\x89PNG',payload)
                self.assertIn('07.00 WIB',transport.call_args.args[2]['caption'])
                self.assertIn('Tes notifikasi',transport.call_args.args[2]['caption'])
                self.assertEqual(a.change(db,actor,dict(action='test')),'TEST_WAIT')
                self.assertTrue(a.inbox(db,actor)['telegram']['testOk'])
                db.execute("UPDATE ca_studio.alert_recipient SET test_at=now()-interval '31 seconds' WHERE actor=%s",(actor,))
                transport.side_effect=a.TelegramFailure('DNS')
                a.change(db,actor,dict(action='test'))
                transport.side_effect=None
                tg=a.inbox(db,actor)['telegram']
                self.assertFalse(tg['testOk'])
                self.assertEqual(tg['testError'],'DNS')
                self.assertEqual(tg['dailyNext'],initial['dailyNext'])
                self.assertIsNone(tg['sent'])
                self.assertIsNone(tg['dailyAttempt'])
                transport.reset_mock()
                transport.return_value={'message_id':1}
                demo=dict(version=str(uuid.uuid4()),datasetId=str(uuid.uuid4()),name='Example',time='2026-12-21')
                report=dict(items=[],demo=demo,coverage={'health':{'total':1,'complete':1}})
                with patch.object(a,'snapshot',return_value=report):
                    box=a.inbox(db,actor)
                    self.assertEqual(box['card']['count'],0)
                    self.assertEqual([i['category'] for i in box['items'] if i['demo']],['health','forensics'])
                    self.assertEqual(a.latest_report(db,actor)['items'],[])
                    a.deliver(db,actor)
                    transport.assert_not_called()
                    a.change(db,actor,dict(action='read',keys=[box['items'][0]['key']]))
                    self.assertEqual([i['read'] for i in a.inbox(db,actor)['items']],[True,False])
                    a.change(db,actor,dict(action='reset_demo'))
                    self.assertFalse(any(i['read'] for i in a.inbox(db,actor)['items']))
                    demo['resolvedAt']='2026-12-22'
                    history=a.inbox(db,actor)
                    self.assertEqual(history['items'],[])
                    self.assertEqual([i['resolvedAt'] for i in history['resolved']],['2026-12-22']*2)
                    self.assertEqual(history['card']['count'],0)
                    a.deliver(db,actor)
                    transport.assert_not_called()
                keys=[str(uuid.uuid4()),str(uuid.uuid4())]
                alerts=[dict(key=k,category=topic,kind=kind,name='DailyTrackingQuery' if topic=='health' else 'Branch summary',
                             detail='Sensitive test data')
                        for k,topic,kind in zip(keys,['health','forensics'],['duplicate','pending'])]
                with patch.object(a,'snapshot',side_effect=lambda *args,**kwargs:dict(items=[dict(i) for i in alerts])):
                    self.assertIsNone(a.change(db,str(actor),dict(action='read',keys=[keys[0],'invalid'])))
                    self.assertTrue(a.inbox(db,actor)['items'][0]['read'])
                    self.assertFalse(a.inbox(db,admin)['items'][0]['read'])
                    a.deliver(db,actor)
                    a.deliver(db,actor)
                    self.assertEqual(transport.call_count,1)
                    body=transport.call_args.args[2]['caption']
                    self.assertIn('1 temuan baru',body)
                    self.assertEqual(transport.call_args.args[1],'sendPhoto')
                    self.assertEqual(a.inbox(db,actor)['card']['count'],2)
                    self.assertIn('Data Health',body)
                    self.assertIn('Kunci ganda',body)
                    self.assertNotIn('Forensics',body)
                    self.assertIn('DailyTrackingQuery',body)
                    self.assertNotIn('Branch summary',body)
                    self.assertNotIn('Sensitive',body)
                    a.change(db,actor,dict(action='topics',health=True,forensics=True))
                    transport.return_value=None
                    a.deliver(db,actor)
                    a.deliver(db,actor)
                    self.assertEqual(transport.call_count,2)
                    self.assertIn('Data Forensics',transport.call_args.args[2]['caption'])
                    self.assertIn('review PIC',transport.call_args.args[2]['caption'])
                    self.assertTrue(a.inbox(db,actor)['telegram']['error'])
                def due():
                    db.execute("UPDATE ca_studio.alert_recipient SET daily_next=now()-interval '6 minutes' WHERE actor=%s",(actor,))
                transport.reset_mock()
                transport.return_value={'message_id':2}
                with patch.object(a,'snapshot',return_value={'items':alerts,'coverage':{}}):
                    due()
                    self.assertTrue(a.inbox(db,actor)['telegram']['overdue'])
                    a.deliver(db,actor)
                    a.deliver(db,actor)
                    transport.assert_called_once()
                    report=transport.call_args.args[2]['caption']
                    self.assertIn('2 temuan aktif',report)
                    self.assertEqual(transport.call_args.args[1],'sendPhoto')
                    self.assertIn('Kunci ganda',report)
                    self.assertIn('review PIC',report)
                    self.assertIn('DailyTrackingQuery',report)
                    self.assertIn('Branch summary',report)
                    self.assertNotIn('Sensitive',report)
                    self.assertTrue(a.inbox(db,actor)['items'][0]['read'])
                    self.assertTrue(a.inbox(db,actor)['telegram']['dailyOk'])
                transport.reset_mock()
                with patch.object(a,'snapshot',return_value={'items':[], 'coverage':{'health':{'total':2,'complete':2}}}):
                    db.execute("UPDATE ca_studio.alert_recipient SET daily_next=now()+interval '1 second' WHERE actor=%s",(actor,))
                    a.deliver(db,actor)
                    transport.assert_not_called()
                    db.execute("UPDATE ca_studio.alert_recipient SET daily_next=now() WHERE actor=%s",(actor,))
                    a.deliver(db,actor)
                    a.deliver(db,actor)
                    transport.assert_called_once()
                    self.assertEqual(a.inbox(db,actor)['telegram']['dailyNext'],initial['dailyNext'])
                    transport.reset_mock()
                    due()
                    transport.return_value=None
                    a.deliver(db,actor)
                    a.deliver(db,actor)
                    transport.assert_called_once()
                    self.assertFalse(a.inbox(db,actor)['telegram']['dailyOk'])
                    self.assertEqual(a.inbox(db,actor)['telegram']['dailyError'],'SERVICE')
                    db.execute("UPDATE ca_studio.alert_recipient SET daily_attempt=now()-interval '16 minutes' WHERE actor=%s",(actor,))
                    transport.return_value={'message_id':3}
                    a.deliver(db,actor)
                    self.assertEqual(transport.call_count,2)
                    report=transport.call_args.args[2]['caption']
                    self.assertIn('BELUM LENGKAP',report)
                    self.assertEqual(a.inbox(db,actor)['card']['state'],'wait')
                    self.assertTrue(a.inbox(db,actor)['telegram']['dailyOk'])
                    self.assertIsNone(a.inbox(db,actor)['telegram']['dailyError'])
                    due()
                    a.change(db,actor,dict(action='topics',health=True,forensics=True,daily=False))
                    a.deliver(db,actor)
                    self.assertEqual(transport.call_count,2)
                    self.assertIsNone(a.inbox(db,actor)['telegram']['dailyNext'])
                    a.change(db,actor,dict(action='topics',health=True,forensics=True,daily=True))
                    self.assertFalse(a.inbox(db,actor)['telegram']['overdue'])
                    due()
                    with patch.object(a,'snapshot',side_effect=RuntimeError('no access')):
                        a.deliver(db,actor)
                    self.assertIn('tidak dapat diperiksa',transport.call_args.args[2]['caption'])
                    a.change(db,actor,dict(action='disconnect'))
                    self.assertFalse(a.inbox(db,actor)['telegram']['verified'])
            finally:
                db.rollback()


if __name__=='__main__':
    unittest.main()
