import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from app.batch_graph import BatchError
from app.batch_sources import read_sources


class BoundedWorkerSourceTests(unittest.TestCase):
    def setUp(self):
        self.spark = MagicMock()
        self.reader = self.spark.read.format.return_value
        self.reader.option.return_value = self.reader
        self.reader.load.return_value.columns = ['value']
        self.source = {'id':'src','kind':'sqlserver','address':'10.8.0.5','hostname':'db.internal',
                       'port':1433,'database':'Fixture','schema':'dbo','table':'Item','username':'fixture',
                       'password':'fixture','encrypt':True,'trust_server_certificate':False,'timeout':10,'row_limit':3}
        self.env = {'STUDIO_SQL_ALLOW_PRIVATE':'true','STUDIO_SQL_ALLOWED_PORTS':'1433'}

    def test_compiles_sql_server_top_from_structured_binding(self):
        with patch.dict(os.environ,self.env,clear=True):
            read_sources(self.spark,[self.source],'/tmp')
        options = dict(call.args for call in self.reader.option.call_args_list)
        self.assertEqual(options['dbtable'],'(SELECT TOP (3) * FROM [dbo].[Item]) AS ca_saved_source')
        self.assertEqual(options['applicationIntent'],'ReadOnly')

    def test_rejects_invalid_limits_and_mixed_policy_before_opening_reader(self):
        for change in ({'row_limit':True},{'row_limit':'3; SELECT 1'},{'row_limit':10001},
                       {'row_access':{'column':'value','values':['x']}}):
            with self.subTest(change=change), patch.dict(os.environ,self.env,clear=True):
                with self.assertRaisesRegex(BatchError,'INVALID_BOUNDED_SOURCE'):
                    read_sources(self.spark,[{**self.source,**change}],'/tmp')
        self.spark.read.format.assert_not_called()

    def test_postgresql_tls_uses_pinned_certificate_name(self):
        source = {**self.source, 'kind': 'postgresql', 'port': 5432, 'encrypt': False}
        source.pop('trust_server_certificate')
        with TemporaryDirectory() as directory:
            hosts = Path(directory) / 'hosts'
            hosts.write_text('10.8.0.5 db.internal\n', encoding='ascii')
            ca = Path(directory) / 'ca.crt'
            ca.touch()
            tls = {
                'STUDIO_SPARK_POSTGRESQL_TLS_ENDPOINT': '10.8.0.5:5432',
                'STUDIO_SPARK_POSTGRESQL_TLS_NAME': 'db.internal',
                'STUDIO_SPARK_POSTGRESQL_TLS_CA': str(ca),
            }
            self.spark.sparkContext.master = 'local[2]'
            self.spark._jvm.java.lang.System.getProperty.return_value = str(hosts)
            address = MagicMock()
            address.getHostAddress.return_value = '10.8.0.5'
            self.spark._jvm.java.net.InetAddress.getAllByName.return_value = [address]
            with patch.dict(os.environ, {**self.env, **tls}, clear=True):
                read_sources(self.spark, [source], directory)
                options = dict(call.args for call in self.reader.option.call_args_list)
                self.assertEqual(options['url'], 'jdbc:postgresql://db.internal:5432/Fixture')
                self.assertEqual(options['sslmode'], 'verify-full')
                self.assertEqual(options['sslrootcert'], str(ca))
                self.spark.read.format.reset_mock()
                hosts.write_text('10.8.0.6 db.internal\n', encoding='ascii')
                with self.assertRaisesRegex(BatchError, 'POSTGRESQL_TLS_ADDRESS_UNVERIFIED'):
                    read_sources(self.spark, [source], directory)
                self.spark.read.format.assert_not_called()
