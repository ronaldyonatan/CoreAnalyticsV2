import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from integration_runtime.files import inspect, FileSourceError
from integration_runtime.typesense import TypesenseDestination,TypesenseError,addresses,document

class FilesTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.path=Path(self.temp.name)/'input'
    def test_csv_infers_types_preserves_zero_ids_and_reads_full_input(self):
        self.path.write_text('id;count;active\n001;2;true\n002;3;false\n')
        result=inspect(self.path,'csv',{'delimiter':';'})
        self.assertEqual(result['columns'],[{'name':'id','type':'string'},{'name':'count','type':'integer'},{'name':'active','type':'boolean'}])
        self.assertEqual(result['rows'][0],['001',2,True]);self.assertEqual(result['row_count'],2)
    def test_headers_encoding_and_type_overrides_are_validated(self):
        self.path.write_bytes('ignored\nid,name\n001,café\n'.encode('cp1252'))
        result=inspect(self.path,'csv',{'header_row':2,'encoding':'cp1252','types':{'id':'integer'}})
        self.assertEqual(result['rows'],[[1,'café']])
        with self.assertRaises(FileSourceError):inspect(self.path,'csv',{'encoding':'utf-8'})
    def test_duplicate_headers_and_conversion_failure_are_not_silently_accepted(self):
        self.path.write_text('a,A\n1,2\n')
        with self.assertRaises(FileSourceError):inspect(self.path,'csv',{})
        self.path.write_text('a\nbad\n')
        with self.assertRaisesRegex(FileSourceError,'CONVERSION'):inspect(self.path,'csv',{'types':{'a':'integer'}})
    def xlsx(self,external=False):
        with zipfile.ZipFile(self.path,'w') as archive:
            archive.writestr('[Content_Types].xml','<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
            archive.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" r:id="s1"/></sheets></workbook>')
            archive.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="s1" Target="worksheets/sheet1.xml"'+(' TargetMode="External"' if external else '')+'/></Relationships>')
            archive.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ID</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>001</t></is></c></row></sheetData></worksheet>')
    def test_xlsx_sheet_selection_uses_values_and_rejects_external_links(self):
        self.xlsx();result=inspect(self.path,'xlsx',{'worksheet':'Data'})
        self.assertEqual(result['worksheets'],['Data']);self.assertEqual(result['rows'],[['001']])
        self.xlsx(external=True)
        with self.assertRaisesRegex(FileSourceError,'EXTERNAL_LINK'):inspect(self.path,'xlsx',{})
    def test_disguised_xlsx_is_rejected(self):
        self.path.write_text('id\n1\n')
        with self.assertRaises(FileSourceError):inspect(self.path,'xlsx',{})
    def test_macro_payload_is_rejected(self):
        self.xlsx()
        with zipfile.ZipFile(self.path,'a') as archive:archive.writestr('xl/vbaProject.bin',b'not executable')
        with self.assertRaisesRegex(FileSourceError,'MACROS_NOT_ALLOWED'):inspect(self.path,'xlsx',{})
    def test_iso_dates_are_inferred_without_evaluating_expressions(self):
        self.path.write_text('day,formula\n2026-11-16,=1+1\n')
        result=inspect(self.path,'csv',{})
        self.assertEqual(result['columns'][0]['type'],'date');self.assertEqual(result['rows'][0],['2026-11-16','=1+1'])

class TypesenseTests(unittest.TestCase):
    def client(self,transport):return TypesenseDestination({'host':'search.example','port':443},'secret-key','203.0.113.0/24',transport=transport,sleep=lambda _:None)
    def test_http200_partial_failure_retries_only_transient_documents(self):
        calls=[]
        def transport(method,path,body,content_type):
            calls.append([json.loads(line) for line in body.splitlines()])
            if len(calls)==1:return 200,b'{"success":true}\n{"success":false,"code":503}\n{"success":false,"code":400,"document":"SECRET ROW"}'
            return 200,b'{"success":true}'
        result=self.client(transport).write_batch('items',[{'id':'1'},{'id':'2'},{'id':'3'}])
        self.assertEqual(calls[1],[{'id':'2'}]);self.assertEqual(result['written'],2);self.assertEqual(result['rejected'],1)
        self.assertNotIn('SECRET',json.dumps(result))
    def test_bad_import_cardinality_is_not_success(self):
        with self.assertRaisesRegex(TypesenseError,'RESPONSE_INVALID'):
            self.client(lambda *args:(200,b'{"success":true}')).write_batch('items',[{'id':'1'},{'id':'2'}])
    def test_ambiguous_transport_failure_is_not_retried(self):
        calls=[]
        def transport(*args):calls.append(1);raise TypesenseError('TYPESENSE_TRANSPORT_UNCERTAIN')
        with self.assertRaises(TypesenseError):self.client(transport).write_batch('items',[{'id':'1'}])
        self.assertEqual(len(calls),1)
    def test_alias_is_not_switched_after_rejections(self):
        calls=[]
        with self.assertRaisesRegex(TypesenseError,'REFRESH_INCOMPLETE'):
            self.client(lambda *args:calls.append(args)).finalize('live','new',1)
        self.assertEqual(calls,[])
    def test_mapping_type_validation_rejects_bad_values(self):
        schema={'fields':[{'name':'amount','type':'int32'}]}
        self.assertEqual(document({'key':'a','x':2},{'x':'amount'},'key',schema),{'id':'a','amount':2})
        with self.assertRaisesRegex(TypesenseError,'TYPE_INVALID'):document({'key':'a','x':'2'},{'x':'amount'},'key',schema)
    def test_host_policy_checks_all_dns_answers_and_blocks_metadata_loopback(self):
        for ip in ('127.0.0.1','169.254.169.254','168.63.129.16','100.64.0.1'):
            with self.subTest(ip=ip),patch('socket.getaddrinfo',return_value=[(2,1,6,'',(ip,443))]):
                with self.assertRaisesRegex(TypesenseError,'HOST_BLOCKED'):addresses('search.example',443,'0.0.0.0/0')
        with patch('socket.getaddrinfo',return_value=[(2,1,6,'',('8.8.8.8',443)),(2,1,6,'',('127.0.0.1',443))]):
            with self.assertRaises(TypesenseError):addresses('search.example',443,'8.8.8.8/32')
    def test_retry_budget_is_bounded(self):
        calls=[]
        def transport(*args):calls.append(1);return 200,b'{"success":false,"code":503}'
        result=self.client(transport).write_batch('items',[{'id':'1'}],retries=2)
        self.assertEqual(len(calls),3);self.assertEqual(result['rejected'],1)

if __name__=='__main__':unittest.main()
