import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import pyarrow as pa
import pyarrow.parquet as pq
from historical_diff import compare_historical
from historical_source_union import build_union


class SourceUnionTests(unittest.TestCase):
    def setUp(self):
        self.temp=TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)
    def source(self,name,amount,*,schema=None):
        directory=self.root/name;directory.mkdir()
        schema=schema or pa.schema([('id',pa.int64()),('day',pa.date32()),('amount',pa.int64())])
        pq.write_table(pa.Table.from_pylist([{'id':1,'day':date(2026,12,9),'amount':amount}],schema=schema),directory/'part-00000.parquet')
        (directory/'_SUCCESS').touch()
        return directory
    def test_union_tracks_identical_keys_from_different_sources(self):
        a=self.source('a',10);b=self.source('b',20);a2=self.source('a2',11);b2=self.source('b2',20)
        before=self.root/'before';after=self.root/'after'
        build_union([{'source_id':'hospital-a','directory':a},{'source_id':'hospital-b','directory':b}],before)
        build_union([{'source_id':'hospital-a','directory':a2},{'source_id':'hospital-b','directory':b2}],after)
        result=compare_historical(before,after,['__ca_source_id','id'],'day','2026-12-10')
        self.assertEqual(result['counts'],{'added':0,'removed':0,'changed':1})
        self.assertEqual(result['items'][0]['old']['__ca_source_id'],'hospital-a')
    def test_duplicate_source_and_schema_mismatch_fail_without_output(self):
        a=self.source('a',1);b=self.source('b','2',schema=pa.schema([('id',pa.int64()),('day',pa.date32()),('amount',pa.string())]))
        output=self.root/'output'
        with self.assertRaisesRegex(ValueError,'DUPLICATE_SOURCE'):
            build_union([{'source_id':'x','directory':a},{'source_id':'x','directory':b}],output)
        with self.assertRaisesRegex(ValueError,'SCHEMA_MISMATCH'):
            build_union([{'source_id':'x','directory':a},{'source_id':'y','directory':b}],output)
        self.assertFalse(output.exists())
    def test_existing_output_never_replaced_and_incomplete_source_rejected(self):
        a=self.source('a',1);b=self.source('b',2);output=self.root/'output';output.mkdir();(output/'keep').touch()
        with self.assertRaisesRegex(ValueError,'DESTINATION_INVALID'):
            build_union([{'source_id':'x','directory':a},{'source_id':'y','directory':b}],output)
        self.assertTrue((output/'keep').exists())
        (b/'_SUCCESS').unlink()
        with self.assertRaisesRegex(ValueError,'SNAPSHOT_INCOMPLETE'):
            build_union([{'source_id':'x','directory':a},{'source_id':'y','directory':b}],self.root/'new')


if __name__=='__main__':unittest.main()
