"""Bounded CSV/XLSX parsing. No Excel execution, external links, or macros."""
import csv
import codecs
import datetime as dt
import math
import re
import zipfile
import xml.etree.ElementTree as ET
from itertools import islice

MAX_ROWS = 200000
MAX_COLUMNS = 200
MAX_CELL = 16384
MAX_EXPANDED = 64 * 1024 * 1024
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
TYPES = {'string', 'integer', 'double', 'boolean', 'date'}

class FileSourceError(ValueError):
    pass

def options(value):
    if not isinstance(value, dict) or set(value) - {'worksheet','header_row','delimiter','encoding','types'}:
        raise FileSourceError('FILE_OPTIONS_INVALID')
    result = {'worksheet':value.get('worksheet',''), 'header_row':value.get('header_row',1),
              'delimiter':value.get('delimiter',','), 'encoding':value.get('encoding','utf-8-sig'), 'types':value.get('types',{})}
    if type(result['header_row']) is not int or not 1 <= result['header_row'] <= 100:
        raise FileSourceError('FILE_HEADER_INVALID')
    if not isinstance(result['worksheet'],str) or len(result['worksheet']) > 128:
        raise FileSourceError('FILE_WORKSHEET_INVALID')
    if result['encoding'] not in ('utf-8','utf-8-sig','utf-16','cp1252','latin-1'):
        raise FileSourceError('FILE_ENCODING_INVALID')
    if result['delimiter'] not in (',',';', '\t','|'):
        raise FileSourceError('FILE_DELIMITER_INVALID')
    if not isinstance(result['types'],dict) or any(not isinstance(k,str) or v not in TYPES for k,v in result['types'].items()):
        raise FileSourceError('FILE_TYPES_INVALID')
    return result

def xml(raw):
    if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():
        raise FileSourceError('FILE_XML_UNSAFE')
    try: return ET.fromstring(raw)
    except ET.ParseError: raise FileSourceError('FILE_FORMAT_INVALID') from None

def workbook(path):
    try:
        archive = zipfile.ZipFile(path)
        names=archive.namelist()
        if len(names)!=len(set(names)) or len(names)>2000 or sum(i.file_size for i in archive.infolist())>MAX_EXPANDED:
            raise FileSourceError('FILE_EXPANSION_LIMIT')
        if any('vbaproject' in n.lower() or n.lower().endswith('.bin') for n in names):
            raise FileSourceError('FILE_MACROS_NOT_ALLOWED')
        if 'xl/workbook.xml' not in names or '[Content_Types].xml' not in names:
            raise FileSourceError('FILE_FORMAT_INVALID')
        content=archive.read('[Content_Types].xml')
        if b'macroEnabled' in content or b'spreadsheetml.sheet.main+xml' not in content:
            raise FileSourceError('FILE_FORMAT_INVALID')
        for name in names:
            if name.endswith('.rels'):
                if any(item.get('TargetMode','').lower()=='external' for item in xml(archive.read(name))):
                    raise FileSourceError('FILE_EXTERNAL_LINK_NOT_ALLOWED')
        rels={item.get('Id'):item.get('Target','') for item in xml(archive.read('xl/_rels/workbook.xml.rels'))}
        sheets={}
        for sheet in xml(archive.read('xl/workbook.xml')).findall(NS+'sheets/'+NS+'sheet'):
            target=rels.get(sheet.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'),'')
            if target.startswith('/'): target=target.lstrip('/')
            else: target='xl/'+target
            if '..' in target.split('/') or not target.startswith('xl/worksheets/') or target not in names:
                raise FileSourceError('FILE_FORMAT_INVALID')
            sheets[sheet.get('name')]=target
        return archive,sheets
    except (zipfile.BadZipFile,KeyError,OSError):
        raise FileSourceError('FILE_FORMAT_INVALID') from None
    except Exception:
        if 'archive' in locals(): archive.close()
        raise

def worksheets(path):
    archive,sheets=workbook(path)
    try: return list(sheets)
    finally: archive.close()

def raw_rows(path, kind, config):
    if kind=='csv':
        csv.field_size_limit(MAX_CELL)
        try:
            with open(path,encoding=config['encoding'],newline='') as stream:
                for row in csv.reader(stream,delimiter=config['delimiter'],strict=True):
                    if any('\x00' in cell for cell in row): raise FileSourceError('FILE_FORMAT_INVALID')
                    yield row
        except (UnicodeError,csv.Error): raise FileSourceError('FILE_FORMAT_INVALID') from None
        return
    archive,sheets=workbook(path)
    try:
        sheet=config['worksheet'] or next(iter(sheets),'')
        if sheet not in sheets: raise FileSourceError('FILE_WORKSHEET_INVALID')
        strings=[]
        if 'xl/sharedStrings.xml' in archive.namelist():
            for item in xml(archive.read('xl/sharedStrings.xml')):
                value=''.join(item.itertext())
                if len(value)>MAX_CELL: raise FileSourceError('FILE_CELL_LIMIT')
                strings.append(value)
        date_styles=set()
        if 'xl/styles.xml' in archive.namelist():
            styles=xml(archive.read('xl/styles.xml'))
            formats={int(item.get('numFmtId')):item.get('formatCode','') for item in styles.findall(NS+'numFmts/'+NS+'numFmt')}
            for index,style in enumerate(styles.findall(NS+'cellXfs/'+NS+'xf')):
                fmt=int(style.get('numFmtId','0'));code=formats.get(fmt,'')
                code=re.sub(r'"[^"]*"|\\.|\[[^\]]*\]','',code)
                if 14<=fmt<=22 or 45<=fmt<=47 or re.search(r'[dy]',code,re.I):date_styles.add(index)
        props=xml(archive.read('xl/workbook.xml')).find(NS+'workbookPr')
        epoch=dt.datetime(1904,1,1) if props is not None and props.get('date1904') in ('1','true') else dt.datetime(1899,12,30)
        root=xml(archive.read(sheets[sheet]))
        expected=1
        for row in root.findall(NS+'sheetData/'+NS+'row'):
            number=int(row.get('r',expected))
            if number < expected or number > MAX_ROWS+100: raise FileSourceError('FILE_ROW_LIMIT')
            while expected < number:
                yield []; expected += 1
            cells=[]
            for cell in row.findall(NS+'c'):
                ref=cell.get('r',''); match=re.fullmatch(r'([A-Z]+)[1-9][0-9]*',ref)
                if not match: raise FileSourceError('FILE_FORMAT_INVALID')
                index=0
                for char in match[1]: index=index*26+ord(char)-64
                if index>MAX_COLUMNS or index<=len(cells): raise FileSourceError('FILE_COLUMN_LIMIT')
                cells.extend(['']*(index-len(cells)))
                value=cell.findtext(NS+'v',''); typ=cell.get('t')
                if typ=='s':
                    try: value=strings[int(value)]
                    except (ValueError,IndexError): raise FileSourceError('FILE_FORMAT_INVALID') from None
                elif typ=='inlineStr': value=''.join(cell.find(NS+'is').itertext()) if cell.find(NS+'is') is not None else ''
                elif typ=='b': value='true' if value=='1' else 'false'
                elif typ=='e': raise FileSourceError('FILE_EXCEL_CELL_ERROR')
                elif value and int(cell.get('s','0')) in date_styles:
                    try:
                        date_value=epoch+dt.timedelta(days=float(value))
                        value=date_value.date().isoformat() if date_value.time()==dt.time() else date_value.isoformat()
                    except (ValueError,OverflowError):raise FileSourceError('FILE_DATE_INVALID') from None
                # Formulas are never executed: only their cached scalar value is read.
                cells[index-1]=value
            yield cells;expected=number+1
    finally: archive.close()

def rows(path,kind,config):
    config=options(config)
    if kind not in ('csv','xlsx'): raise FileSourceError('FILE_FORMAT_INVALID')
    source=raw_rows(path,kind,config)
    try:
        for _ in range(config['header_row']-1): next(source)
        header=next(source)
        if not header or len(header)>MAX_COLUMNS or any(not name.strip() or len(name)>128 for name in header) or len({name.casefold() for name in header})!=len(header):
            raise FileSourceError('FILE_HEADER_INVALID')
        if set(config['types'])-set(header): raise FileSourceError('FILE_TYPES_INVALID')
        yield header
        count=0
        for row in source:
            if not row or not any(cell!='' for cell in row): continue
            count+=1
            if count>MAX_ROWS: raise FileSourceError('FILE_ROW_LIMIT')
            if len(row)>len(header) or any(len(value)>MAX_CELL for value in row): raise FileSourceError('FILE_ROW_INVALID')
            yield [None if value=='' else value for value in row+['']*(len(header)-len(row))]
    except StopIteration: raise FileSourceError('FILE_HEADER_INVALID') from None
    finally: source.close()

def infer(value):
    if value is None: return None
    if value.lower() in ('true','false'): return 'boolean'
    if re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',value):
        try:dt.date.fromisoformat(value);return 'date'
        except ValueError:pass
    if re.fullmatch(r'-?(?:0|[1-9][0-9]*)',value):
        if len(value)>20:return 'string'
        number=int(value)
        return 'integer' if -(2**63)<=number<2**63 else 'string'
    if re.fullmatch(r'-?(?:0|[1-9][0-9]*)\.[0-9]+(?:[eE][+-]?[0-9]+)?',value) and math.isfinite(float(value)): return 'double'
    return 'string'

def convert(value,typ):
    if value is None: return None
    try:
        if typ=='string': return str(value)
        if typ=='integer':
            if not re.fullmatch(r'[+-]?[0-9]+',value): raise ValueError()
            number=int(value)
            if not -(2**63)<=number<2**63: raise ValueError()
            return number
        if typ=='double':
            number=float(value)
            if not math.isfinite(number): raise ValueError()
            return number
        if typ=='boolean':
            if value.lower() not in ('true','false','0','1'): raise ValueError()
            return value.lower() in ('true','1')
        if typ=='date': return dt.date.fromisoformat(value).isoformat()
    except (ValueError,OverflowError): raise FileSourceError('FILE_TYPE_CONVERSION_FAILED') from None
    raise FileSourceError('FILE_TYPES_INVALID')

def inspect(path,kind,config):
    config=options(config); stream=rows(path,kind,config); header=next(stream)
    types=[None]*len(header); preview=[];count=0
    for row in stream:
        count+=1
        if len(preview)<50: preview.append(row)
        for i,value in enumerate(row):
            typ=infer(value)
            if typ is None: continue
            if types[i] is None: types[i]=typ
            elif types[i]!=typ: types[i]='double' if {types[i],typ}<= {'integer','double'} else 'string'
            if header[i] in config['types']: convert(value,config['types'][header[i]])
    schema=[{'name':name,'type':config['types'].get(name) or types[i] or 'string'} for i,name in enumerate(header)]
    return {'columns':schema,'rows':[[convert(v,schema[i]['type']) for i,v in enumerate(row)] for row in preview],
            'row_count':count,'has_more':count>50,'worksheets':worksheets(path) if kind=='xlsx' else []}

def read_batches(path,kind,config,schema,batch_size=1000):
    stream=rows(path,kind,config);header=next(stream)
    if header!=[c['name'] for c in schema]: raise FileSourceError('FILE_SCHEMA_CHANGED')
    while True:
        batch=list(islice(stream,batch_size))
        if not batch: return
        yield [[convert(value,schema[i]['type']) for i,value in enumerate(row)] for row in batch]
