"""Exercise the native SQL policy in actual release images, without network or patient data."""
from types import SimpleNamespace
from unittest.mock import patch, MagicMock
from uuid import uuid4
import os
from pathlib import Path

service = 'studio-worker' if Path('/opt/studio-worker/app/batch_sources.py').exists() and os.getenv('TEST_WORKER') else 'voice-auth'
primary, connection, dataset = [str(uuid4()) for _ in range(3)]
os.environ.update(CORE_API_URL='https://fixture.invalid', BEAM_X_CONNECTION='fixture', BEAM_X_TOKEN='fixture',
    CORE_PG_POOL_PROFILE='production', CORE_PG_POOL_SERVICE=service, STUDIO_PARQUET_STORAGE='oss',
    CORE_SQL_QUERY_PRODUCTION='YES', C1_STUDIO_NATIVE_CONNECTIONS_ENABLED='YES_LOCAL_ONLY',
    STUDIO_DATASET_QUERY_SQLSERVER_ENABLED='true', C1_NATIVE_SQLSERVER_QUERY_TRIAL='YES_LOCAL_ONLY',
    STUDIO_DATASET_QUERY_CONNECTION_ID=primary, STUDIO_DATASET_QUERY_EXECUTION_LOGIN='existing_reader')
from app.services import studio_native_query_policy as policy
from app.services.studio_local_sqlserver_query import verify_local_base_tables
query = """select a.RegistrationNo from registration a
left join PatientIdentityTracking B on b.RegistrationNo = a.RegistrationNo
where b.RegistrationNo is NULL and cast(a.RegistrationDate as date) = cast(getdate() as date)
and IsVoid = 0 and IsConsul = 0 and IsTransferedToInpatient = 0 and SRRegistrationType = 'OPR'"""
login='fixture_reader'
target = SimpleNamespace(username=login,timeout=20)
identity = (login,)+(0,)*8

def refused(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError('expected refusal')

with patch('app.connectors.sqlserver.open_readonly_connection') as connect:
    data = connect.return_value.cursor.return_value.fetchone
    valid=[identity,(1,),(0,),(2,),(0,)]
    data.side_effect=valid
    assert len(verify_local_base_tables(target,query))==2
    for rows in ([None], [('other',)+identity[1:]], [(login,1)+identity[2:]], [identity,None],
                 [identity,(1,),(0,),(2,),(1,)]):
        data.side_effect=rows
        refused(lambda:verify_local_base_tables(target,query))
    for sql in ('DELETE FROM registration','SELECT * FROM otherdb.dbo.registration','SELECT * FROM registration; DROP TABLE example'):
        refused(lambda:verify_local_base_tables(target,sql))
    if service=='studio-worker':
        from app.services.studio_native_pipeline_dispatcher import pin_private_driver_sources
        from app.services.studio_dispatcher import driver_environment
        request={'sources':[dict(kind='sqlserver_query',identity_mode='connection',username=login,execution_login=login,
                                connection_id=connection,address='10.1.1.1')]}
        def pin(**changes):
            child=driver_environment(os.environ)
            pin_private_driver_sources(child,{'sources':[{**request['sources'][0],**changes}]},('10.1.1.1',))
            return child
        child=pin()
        assert child['STUDIO_DATASET_QUERY_CONNECTION_ID']==connection
        assert child['STUDIO_DATASET_QUERY_EXECUTION_LOGIN']==login
        assert os.environ['STUDIO_DATASET_QUERY_CONNECTION_ID']==primary
        refused(lambda:pin(connection_id=primary))
        refused(lambda:pin(username='sa',execution_login='sa'))
        refused(lambda:pin(identity_mode='unknown'))
        refused(lambda:pin(execution_login='different'))
        assert pin(connection_id=primary,username='existing_reader',execution_login='existing_reader')['STUDIO_DATASET_QUERY_CONNECTION_ID']==primary
        with patch.dict(os.environ,CA_SHARED_SLOT='tenant'):
            assert pin()['STUDIO_DATASET_QUERY_CONNECTION_ID']==primary
        print('PASS Spark scoped connection pin, previous login, tenant, SQL and permission checks')
    else:
        from flask import Flask
        from app.routes import c1_studio_native_connections_api as api
        app=Flask(__name__)
        app.register_blueprint(api.native_connections_bp)
        client=app.test_client()
        url='/api/studio/native-connections'
        base=url+'/'+connection+'/sql-query-'
        assert client.post(base+'preview',json={'query':query}).status_code==401
        with patch.object(api,'_principal',return_value='actor'), patch.object(api,'_mutating'), patch.object(api,'call') as call, \
             patch.object(api,'runtime_call') as runtime, patch.object(api,'_runtime_body',return_value={'connector_type':'sqlserver','login_username':login}), \
             patch.object(api,'_target',return_value=target), patch('app.services.studio_native_sqlserver_preview.preview',return_value={}) as preview, \
             patch('app.services.studio_native_sqlserver_query.create',return_value={'success':True}) as create, \
             patch('app.services.studio_native_sqlserver_query.edit',return_value={'success':True,'data':{'connection_id':connection}}):
            call.side_effect=lambda *a,**kw:dict(success=True,data=[dict(connection_id=connection,connector_type='sqlserver'),dict(connection_id=dataset,connector_type='postgresql')])
            assert [r['sql_query_enabled'] for r in client.get(url).json['data']]==[True,False]
            with patch.dict(os.environ,STUDIO_SLOT='tenant'):
                assert not client.get(url).json['data'][0]['sql_query_enabled']
                assert client.post(base+'preview',json={'query':query}).status_code==503
            runtime.return_value=dict(success=False,code='NATIVE_CONNECTION_ACCESS_DENIED')
            assert client.post(base+'preview',json={'query':query}).status_code==403
            preview.assert_not_called()
            runtime.return_value=dict(success=True,version=5)
            data.side_effect=valid*3
            response=client.post(base+'preview',json={'query':query})
            assert response.status_code==200,response.json
            payload=dict(query=query,dataset_name='test',description='')
            response=client.post(base+'datasets',json=payload)
            assert response.status_code==201,response.json
            assert str(create.call_args.args[2])==connection
            edit_url=url+'/stored-datasets/'+dataset+'/sql-query'
            assert client.get(edit_url).status_code==200
            response=client.put(edit_url,json=dict(query=query,expected_version=5))
            assert response.status_code==200,response.json
            data.side_effect=[identity,(1,),(1,)]
            assert client.post(base+'datasets',json=payload).json['code']=='QUERY_EXECUTION_IDENTITY_UNSAFE'
            assert create.call_count==1
            print('PASS SQL list, preview, save, edit, ACL, tenant, SQL and permission checks')
