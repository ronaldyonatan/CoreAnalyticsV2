import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq
from health_duplicates import build_positions, compare_page, create_app


class DuplicateDetail(unittest.TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.names=['key "A"', 'Line.No', 'notes']
        self.groups=[]
        # The largest group crosses files and has a NULL key row before it.
        rows=[(None,1,'null'),(1,1,'same'),(2,2,'x'),(3,1,'q'),(None,1,'null'),
              (1,1,'same'),(2,3,'x'),(2,4,'x'),(2,5,'x'),(2,6,'x'),(2,7,'x')]
        for i,part in enumerate([rows[:4],rows[4:]]):
            path=self.root/f'part-{i}.parquet'
            table=pa.Table.from_pylist([dict(zip(self.names,values)) for values in part])
            pq.write_table(table,path,row_group_size=2)
            for group in range((len(part)+1)//2):
                start=i*4+group*2
                self.groups.append((path,group,start,min(start+2,i*4+len(part))))

    def read(self,keys,group,page=1):
        index=build_positions(self.groups,self.names,keys)
        self.addCleanup(index.close)
        return compare_page(index,self.groups,self.names,keys,group,page,1)

    def test_grouping_and_reference(self):
        keys=self.names[:1]
        first=self.read(keys,1)
        self.assertEqual((first['groups'],first['size'],first['pages']),(2,6,2))
        self.assertEqual(first['positions'],[3,7,8,9,10])
        self.assertEqual(first['different'],[False,True,False])
        self.assertEqual(self.read(keys,1,2)['positions'],[3,11])
        self.assertEqual(self.read(keys,2)['positions'],[2,6])
        self.assertEqual(self.read(self.names[:2],1)['positions'],[2,6])
        with self.assertRaises(ValueError):
            self.read(keys,1,3)

    def test_identical_nulls_and_access(self):
        self.assertEqual(self.read([],1)['positions'],[1,5])
        self.assertEqual(self.read([],2)['different'],[False,False,False])
        client=create_app(self.root,self.root,'s'*40).test_client()
        self.assertEqual(client.post('/internal/duplicates',json={}).status_code,403)


if __name__=='__main__':
    unittest.main()
