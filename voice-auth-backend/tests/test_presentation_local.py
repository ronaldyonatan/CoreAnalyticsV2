"""Exercise endpoints and PostgreSQL constraints with synthetic accounts. Always roll back."""
import os
import unittest
from contextlib import nullcontext
from unittest.mock import patch
from uuid import uuid4

from flask import Blueprint, Flask, jsonify
from app.services import presentation_designer as pd


@unittest.skipUnless(os.getenv('STUDIO_PRESENTATION_DESIGNER')=='YES_LOCAL_ONLY','Requires the local designer')
class PresentationTest(unittest.TestCase):
    def test_revisions(self):
        app=Flask(__name__)
        app.testing=True
        owner,peer=str(uuid4()),str(uuid4())
        user=[None]
        from app.studio_native_runtime import register_native_studio
        register_native_studio(app)
        bp=Blueprint('enterprise_architecture',__name__)
        def reply(status=200,**result):
            return jsonify(result),status
        allow_project=[True]
        member=lambda *args,**kwargs:(True,) if allow_project[0] else None
        pd.register(bp,lambda:user[0],member,reply)
        app.register_blueprint(bp)
        api=app.test_client()
        body={'name':'Demo','version':0,'slides':[{'name':'A','items':[
            dict(kind='chart',x=0,y=0,w=800,h=500,chartId=str(uuid4())),
            dict(kind='text',x=0,y=500,w=500,h=100,text='Grafik',bold=True,align='left',color='#ffeedd',size=20),
            dict(kind='image',x=800,y=0,w=450,h=350,src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')]}]}
        self.assertEqual(api.get('/presentations').status_code,401)
        with patch.dict(os.environ,STUDIO_PRESENTATION_DESIGNER=''):
            self.assertEqual(api.post('/presentations',json=body).status_code,423)
        self.assertEqual(api.post('/presentations',json=body).status_code,401)
        user[0]=owner
        self.assertEqual(api.post('/presentations',json=body).status_code,403)
        with pd.identity_connect(application_name='local_slide_test') as db:
            try:
                db.execute('SET TRANSACTION READ WRITE')
                self.assertFalse(pd.designer(db.cursor(),peer))
                with patch.object(pd,'identity_connect',return_value=nullcontext(db)), \
                     patch.object(pd,'valid_csrf',return_value=True),patch.object(pd,'designer',return_value=True):
                    self.assertEqual(api.post('/presentations',json={**body,'slides':[]}).status_code,400)
                    result=api.post('/presentations',json=body)
                    self.assertEqual(result.status_code,200,result.json)
                    ref=result.json['data']
                    self.assertEqual(ref['version'],1)
                    path='/presentations/'+ref['id']
                    state={'projectWorkspaces':{'p':{'records':[{'kind':'meeting','id':'m','presentationDeck':ref}]}}}
                    self.assertTrue(pd.valid_links(db.cursor(),owner,state,{},member))
                    self.assertFalse(pd.valid_links(db.cursor(),peer,state,{},member))
                    settings=dict(dataset_id=str(uuid4()),dataset_kind='STORED',dateField='TransactionDate',
                        yearOnly=False,branchField='HealthcareName',year='2026',branch='A',quarter=3)
                    updated=dict(body,name='Revised',version=1,filters=settings)
                    for bad in (dict(year='2026-01'),dict(dateField=''),dict(branchField='TransactionDate'),dict(yearOnly=1),
                                dict(yearOnly=True),dict(quarter=5),dict(quarter=False),dict(year='')):
                        self.assertEqual(api.put(path,json=dict(updated,filters={**settings,**bad})).status_code,400)
                    self.assertEqual(api.put(path,json=updated).json['data']['version'],2)
                    self.assertEqual(api.put(path,json=updated).status_code,409)
                    self.assertEqual(api.get('/presentations').json['data'][0]['version'],2)
                    self.assertEqual(api.get(path+'?version=1').json['data']['name'],'Demo')
                    self.assertNotIn('filters',api.get(path+'?version=1').json['data'])
                    self.assertEqual(api.get(path+'?version=2').json['data']['filters'],settings)
                    user[0]=peer
                    self.assertEqual(api.get('/presentations').json['data'],[])
                    self.assertEqual(api.get(path+'?version=1').status_code,404)
                    self.assertEqual(api.get(path+'?version=1&meeting=unlinked').status_code,404)
                    # Model a saved meeting without modifying the shared EA document.
                    with patch.object(pd,'links',return_value=list(pd.links(state))),patch.object(pd,'designer',return_value=False):
                        self.assertEqual(api.get('/presentations').status_code,403)
                        self.assertEqual(api.get(path+'?version=1&meeting=m').json['data']['slides'],body['slides'])
                        self.assertEqual(api.get(path+'?version=2&meeting=m').status_code,404)
                        self.assertEqual(api.get(path+'?version=1&meeting=other').status_code,404)
                        allow_project[0]=False
                        self.assertEqual(api.get(path+'?version=1&meeting=m').status_code,404)
                    self.assertEqual(api.put(path,json=updated).status_code,409)
                    self.assertFalse(pd.image_ok('data:image/png;base64,AAAA'))
                    self.assertFalse(pd.valid_item(dict(kind='chart',x=1024,y=0,w=500,h=300,chartId=str(uuid4()))))
            finally:
                db.rollback()


if __name__=='__main__':
    unittest.main()
