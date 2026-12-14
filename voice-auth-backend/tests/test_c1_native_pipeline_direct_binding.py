import copy
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import Mock, patch
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.services import studio_native_pipeline_dispatcher as native
from app.connectors.sqlserver import SqlServerTarget
from app.connectors.sqlserver_adapter import bind_source, make_target
from tests.test_studio_batch_bindings import graph


class NativeDirectBindingTests(unittest.TestCase):
    def setUp(self):
        self.graph = graph()
        self.dataset = self.graph['sources'][0]['dataset_id']
        self.run = str(uuid.uuid4())
        self.metadata = {'object_status':'NATIVE_DIRECT_DATASET','access_mode':'DIRECT',
                         'source_kind':'RELATION','connector_type':'sqlserver',
                         'connection_active':True,'row_policy_enabled':False,
                         'connection_id':str(uuid.uuid4()),'source_schema':'dbo','source_name':'Sales'}

    def test_only_authorized_native_direct_relation_is_forwarded(self):
        authorize = Mock(return_value=self.metadata)
        target = Mock()
        original = copy.deepcopy(self.graph)
        with patch.object(native, 'bind_run', return_value={'run_id':self.run}) as bind:
            result = native.bind_native_direct_inputs('actor', self.run, self.graph, authorize, target)
        self.assertEqual(result['run_id'], self.run)
        authorize.assert_called_once_with('actor',self.dataset)
        self.assertEqual(bind.call_args.args[3][self.dataset], self.metadata)
        self.assertEqual(self.graph, original)
        target.assert_not_called()

    def test_denied_inactive_row_policy_and_query_cannot_resolve_credentials(self):
        variants = [None, {**self.metadata,'object_status':'SHADOW_CATALOG_ONLY'},
                    {**self.metadata,'connection_active':False}, {**self.metadata,'row_policy_enabled':True},
                    {**self.metadata,'row_policy_enabled':None}, {**self.metadata,'source_kind':'QUERY'},
                    {**self.metadata,'connector_type':'typesense'}, {**self.metadata,'source_name':'\x00'}]
        for value in variants:
            target = Mock()
            with self.subTest(value=value), patch.object(native,'bind_run') as bind:
                with self.assertRaises((ValueError,PermissionError)):
                    native.bind_native_direct_inputs('actor',self.run,self.graph,lambda *_:value,target)
                bind.assert_not_called()
                target.assert_not_called()

    def test_all_datasets_authorized_before_any_credential_resolution(self):
        request = copy.deepcopy(self.graph)
        second = str(uuid.uuid4())
        request['sources'].append({'id':'other','kind':'dataset','dataset_id':second})
        target = Mock()
        authorize = Mock(side_effect=[self.metadata,None])
        with patch.object(native,'validate_batch_graph'), patch.object(native,'bind_run') as bind:
            with self.assertRaises(PermissionError):
                native.bind_native_direct_inputs('actor',self.run,request,authorize,target)
        self.assertEqual(authorize.call_count,2)
        target.assert_not_called()
        bind.assert_not_called()

    def test_authorized_relation_binds_using_validated_target(self):
        target = SqlServerTarget('source.internal',1433,'Example','reader','synthetic-secret')
        connector = SimpleNamespace(validate_target=lambda _:('source.internal','10.8.0.5'),bind_source=bind_source)
        original = copy.deepcopy(self.graph)
        with patch('app.services.studio_batch_bindings.resolve', return_value=connector):
            result = native.bind_native_direct_inputs('actor',self.run,self.graph,
                lambda *_:self.metadata,lambda *_:target)
        self.assertEqual(result['sources'][0]['kind'],'sqlserver')
        self.assertEqual(result['sources'][0]['address'],'10.8.0.5')
        self.assertEqual(result['sources'][0]['table'],'Sales')
        self.assertEqual(self.graph,original)
        self.assertNotIn('synthetic-secret',str(self.graph))

    def test_leased_binding_decrypts_only_after_lease_and_version_checks(self):
        key, nonce = b'k'*32, b'n'*12
        connection = self.metadata['connection_id']
        ciphertext = AESGCM(key).encrypt(nonce,b'synthetic-secret',
            f'coreanalytics-studio-native-connections-v2:{connection}'.encode())
        metadata = {**self.metadata,'dataset_version':1,'connection_version':7}
        envelope = {'success':True,'target':{'connector_type':'sqlserver','server_host':'source.internal',
                    'server_port':1433,'database_name':'Example','login_username':'reader',
                    'encrypt_transport':True,'trust_server_certificate':False,'connection_timeout_seconds':10},
                    'nonce_hex':nonce.hex(),'ciphertext_hex':ciphertext.hex()}
        store = Mock()
        store.direct_source.return_value = metadata
        store.direct_source_target.return_value = envelope
        connector = SimpleNamespace(validate_target=lambda _:('source.internal','10.8.0.5'),
                                    bind_source=bind_source,make_target=make_target)
        worker = str(uuid.uuid4())
        with patch('app.connectors.registry.resolve',return_value=connector), \
             patch('app.services.studio_batch_bindings.resolve',return_value=connector), \
             patch('app.routes.c1_studio_native_connections_api._vault_key',return_value=key):
            result = native.bind_leased_direct_inputs(store,worker,'actor',self.run,self.graph)
        store.direct_source.assert_called_once_with(worker,self.run,self.dataset)
        store.direct_source_target.assert_called_once_with(worker,self.run,self.dataset,1,7)
        self.assertEqual(result['sources'][0]['password'],'synthetic-secret')
        self.assertEqual(result['sources'][0]['address'],'10.8.0.5')
        self.assertNotIn('synthetic-secret',str(self.graph))

    def test_leased_binding_denied_before_fetching_encrypted_credentials(self):
        store=Mock()
        store.direct_source.side_effect=PermissionError('DATASET_NOT_FOUND')
        with self.assertRaises(PermissionError):
            native.bind_leased_direct_inputs(store,str(uuid.uuid4()),'actor',self.run,self.graph)
        store.direct_source_target.assert_not_called()


class NativeDriverNetworkPolicyTests(unittest.TestCase):
    def test_explicit_private_ip_is_pinned_for_one_driver(self):
        from app.services.studio_native_pipeline_dispatcher import pin_private_driver_sources

        request = {"sources": [
            {"kind": "sqlserver_query", "address": "10.2.3.4"},
            {"kind": "postgresql", "address": "8.8.8.8"},
        ]}
        environment = {}
        pin_private_driver_sources(environment, request, ("10.2.3.4",))
        self.assertEqual(environment, {
            "STUDIO_SQL_ALLOW_PRIVATE": "true",
            "STUDIO_SQL_ALLOWED_NETWORKS": "10.2.3.4/32,8.8.8.8/32",
        })
        missing = {}
        pin_private_driver_sources(missing, request, ())
        self.assertEqual(missing, {})
        denied = {"STUDIO_SQL_ALLOW_PRIVATE": "false"}
        pin_private_driver_sources(denied, request, ("10.2.3.4",))
        self.assertEqual(denied, {"STUDIO_SQL_ALLOW_PRIVATE": "false"})
        restricted = {"STUDIO_SQL_ALLOWED_NETWORKS": "10.2.3.4/32"}
        pin_private_driver_sources(restricted, request, ("10.2.3.4",))
        self.assertEqual(restricted["STUDIO_SQL_ALLOWED_NETWORKS"], "10.2.3.4/32")
