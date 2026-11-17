"""Pinned-address Typesense adapter; HTTP requires an explicit private endpoint."""
import http.client
import ipaddress
import json
import math
import re
import socket
import ssl
import time
from urllib.parse import quote, urlencode

class TypesenseError(ValueError):
    pass

def endpoint(config,allowed_http_endpoints=''):
    if not isinstance(config,dict): raise TypesenseError('TYPESENSE_CONFIG_INVALID')
    host=config.get('host');port=config.get('port',443);timeout=config.get('timeout',10)
    if not isinstance(host,str) or not host or len(host)>253 or not re.fullmatch(r'[A-Za-z0-9.:-]+',host) or host.endswith('.'):
        raise TypesenseError('TYPESENSE_HOST_INVALID')
    if type(port) is not int or not 1<=port<=65535 or type(timeout) is not int or not 1<=timeout<=60:
        raise TypesenseError('TYPESENSE_CONFIG_INVALID')
    if type(config.get('https',True)) is not bool: raise TypesenseError('TYPESENSE_CONFIG_INVALID')
    if not config.get('https',True):
        try:
            ip=ipaddress.ip_address(host)
            private=any(ip.version==4 and ip in ipaddress.ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))
        except ValueError: private=False
        if not private or f'{host}:{port}' not in {item.strip() for item in allowed_http_endpoints.split(',') if item.strip()}:
            raise TypesenseError('TYPESENSE_HTTP_NOT_ALLOWED')
    return host,port,timeout

def addresses(host,port,networks):
    # Explicit network allowlist is mandatory, including private installations.
    try:
        allowed=[ipaddress.ip_network(value.strip(),strict=True) for value in networks.split(',') if value.strip()]
        if not allowed: raise ValueError()
        resolved={ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(host,port,type=socket.SOCK_STREAM)}
        if not resolved: raise ValueError()
        for ip in resolved:
            if (ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved
                or ip.version==6 and ip.ipv4_mapped or ip in ipaddress.ip_network('100.64.0.0/10')
                or ip in ipaddress.ip_network('198.18.0.0/15') or str(ip)=='168.63.129.16'
                or not any(ip.version==net.version and ip in net for net in allowed)):
                raise ValueError()
        return sorted(resolved,key=str)[0]
    except (ValueError,socket.gaierror): raise TypesenseError('TYPESENSE_HOST_BLOCKED') from None

class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self,host,port,address,timeout):
        super().__init__(host,port,timeout=timeout,context=ssl.create_default_context());self.address=str(address)
    def connect(self):
        raw=socket.create_connection((self.address,self.port),self.timeout)
        try:self.sock=self._context.wrap_socket(raw,server_hostname=self.host)
        except Exception:raw.close();raise

class PinnedHTTP(http.client.HTTPConnection):
    def __init__(self,host,port,address,timeout):
        super().__init__(host,port,timeout=timeout);self.address=str(address)
    def connect(self):
        self.sock=socket.create_connection((self.address,self.port),self.timeout)

def name(value):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',value): raise TypesenseError('TYPESENSE_NAME_INVALID')
    return value

class TypesenseDestination:
    def __init__(self,config,key,networks,transport=None,sleep=time.sleep,*,allowed_http_endpoints=''):
        self.host,self.port,self.timeout=endpoint(config,allowed_http_endpoints)
        self.https=config.get('https',True)
        if not isinstance(key,str) or not key or len(key)>4096 or any(c in key for c in '\r\n'):
            raise TypesenseError('TYPESENSE_KEY_INVALID')
        self.key=key;self.networks=networks;self.transport=transport;self.sleep=sleep
    def request(self,method,path,body=None,content_type='application/json'):
        if self.transport: return self.transport(method,path,body,content_type)
        address=addresses(self.host,self.port,self.networks)
        conn=(PinnedHTTPS if self.https else PinnedHTTP)(self.host,self.port,address,self.timeout)
        try:
            conn.request(method,path,body=body,headers={'X-TYPESENSE-API-KEY':self.key,'Content-Type':content_type,'Accept':'application/json'})
            response=conn.getresponse();raw=response.read(4*1024*1024+1)
            if len(raw)>4*1024*1024:raise TypesenseError('TYPESENSE_RESPONSE_LIMIT')
            # http.client does not follow redirects: no credential forwarding.
            return response.status,raw
        except ssl.SSLCertVerificationError: raise TypesenseError('TYPESENSE_CERTIFICATE_INVALID') from None
        except ssl.SSLError as exc:
            raise TypesenseError('TYPESENSE_TLS_REQUIRED' if exc.reason=='WRONG_VERSION_NUMBER' else 'TYPESENSE_TLS_FAILED') from None
        except (OSError,http.client.HTTPException): raise TypesenseError('TYPESENSE_TRANSPORT_UNCERTAIN') from None
        finally:conn.close()
    def json_request(self,method,path,body=None):
        status,raw=self.request(method,path,json.dumps(body,allow_nan=False).encode() if body is not None else None)
        if status in (401,403):raise TypesenseError('TYPESENSE_AUTH_FAILED')
        if not 200<=status<300:raise TypesenseError('TYPESENSE_REQUEST_FAILED')
        try:return json.loads(raw)
        except (ValueError,TypeError):raise TypesenseError('TYPESENSE_RESPONSE_INVALID') from None
    def test_connection(self):
        result=self.json_request('GET','/health')
        if not isinstance(result,dict) or result.get('ok') is not True:raise TypesenseError('TYPESENSE_UNHEALTHY')
        # /health is public: verify that the supplied key can read connector metadata too.
        if not isinstance(self.collections(),list):raise TypesenseError('TYPESENSE_RESPONSE_INVALID')
        return {'status':'CONNECTED'}
    def collections(self):return self.json_request('GET','/collections')
    def schema(self,collection):return self.json_request('GET','/collections/'+quote(name(collection),safe=''))
    def create_collection(self,schema):
        validate_schema(schema)
        return self.json_request('POST','/collections',schema)
    def switch_alias(self,alias,collection):
        return self.json_request('PUT','/aliases/'+name(alias),{'collection_name':name(collection)})
    def write_batch(self,collection,documents,mode='upsert',retries=3):
        name(collection)
        if mode not in ('create','upsert','update') or not isinstance(documents,list) or len(documents)>1000:
            raise TypesenseError('TYPESENSE_BATCH_INVALID')
        if not documents:return {'written':0,'failed':0,'rejected':0,'retried':0,'errors':[]}
        ids=set()
        for doc in documents:
            if not isinstance(doc,dict) or not isinstance(doc.get('id'),str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,256}',doc['id']) or doc['id'] in ids:
                raise TypesenseError('TYPESENSE_DOCUMENT_ID_INVALID')
            ids.add(doc['id'])
        pending=documents;written=0;rejected=0;retried=0;errors=[]
        for attempt in range(retries+1):
            payload='\n'.join(json.dumps(doc,ensure_ascii=False,allow_nan=False,separators=(',',':')) for doc in pending).encode()
            if len(payload)>4*1024*1024:raise TypesenseError('TYPESENSE_BATCH_TOO_LARGE')
            status,raw=self.request('POST','/collections/'+collection+'/documents/import?'+urlencode({'action':mode,'dirty_values':'reject'}),payload,'text/plain')
            # A transport timeout or HTTP 5xx can be ambiguous: never replay blindly.
            if status==429:
                if attempt<retries:self.sleep(min(8,0.5*2**attempt));retried+=len(pending);continue
                rejected+=len(pending);errors.append({'code':'RATE_LIMITED','count':len(pending)});break
            if status!=200:raise TypesenseError('TYPESENSE_IMPORT_FAILED')
            try:
                outcomes=[json.loads(line) for line in raw.decode().splitlines()]
                if len(outcomes)!=len(pending) or any(type(item.get('success')) is not bool for item in outcomes):raise ValueError()
            except (ValueError,TypeError,AttributeError,UnicodeError):raise TypesenseError('TYPESENSE_IMPORT_RESPONSE_INVALID') from None
            again=[]
            for doc,outcome in zip(pending,outcomes):
                if outcome['success']:written+=1;continue
                code=outcome.get('code')
                if code in (429,503) and attempt<retries:again.append(doc)
                else:
                    rejected+=1
                    label=str(code) if type(code)is int else 'DOCUMENT_REJECTED'
                    entry=next((item for item in errors if item['code']==label),None)
                    if entry:entry['count']+=1
                    elif len(errors)<20:errors.append({'code':label,'count':1})
            if not again:break
            pending=again;retried+=len(again);self.sleep(min(8,0.5*2**attempt))
        return {'written':written,'failed':rejected,'rejected':rejected,'retried':retried,'errors':errors}
    def finalize(self,alias,collection,failed):
        if failed:raise TypesenseError('TYPESENSE_REFRESH_INCOMPLETE')
        return self.switch_alias(alias,collection)

def validate_schema(schema):
    if not isinstance(schema,dict) or set(schema)-{'name','fields','default_sorting_field'} or not isinstance(schema.get('fields'),list) or not 1<=len(schema['fields'])<=200:
        raise TypesenseError('TYPESENSE_SCHEMA_INVALID')
    name(schema.get('name'));seen=set()
    for field in schema['fields']:
        if not isinstance(field,dict) or set(field)-{'name','type','optional','facet','index','sort'} or not isinstance(field.get('name'),str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}|\.\*',field['name']) or field['name'] in seen:
            raise TypesenseError('TYPESENSE_SCHEMA_INVALID')
        seen.add(field['name'])
        if field.get('type') not in ('string','int32','int64','float','bool','string[]','int32[]','int64[]','float[]','bool[]','auto'):
            raise TypesenseError('TYPESENSE_SCHEMA_INVALID')
        if any(type(field[k])is not bool for k in ('optional','facet','index','sort') if k in field):raise TypesenseError('TYPESENSE_SCHEMA_INVALID')

def document(row,mapping,id_column,schema):
    if id_column not in row or row[id_column] is None:raise TypesenseError('TYPESENSE_DOCUMENT_ID_INVALID')
    result={target:row[source] for source,target in mapping.items() if source in row and row[source] is not None}
    result['id']=str(row[id_column])
    if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,256}',result['id']):raise TypesenseError('TYPESENSE_DOCUMENT_ID_INVALID')
    for field in schema.get('fields',[]):
        key=field['name'];typ=field['type'];value=result.get(key)
        if key=='.*' or typ=='auto':continue
        if value is None:
            if not field.get('optional',False):raise TypesenseError('TYPESENSE_FIELD_REQUIRED')
            continue
        def valid(v,t):
            if t=='string':return isinstance(v,str)
            if t=='bool':return type(v)is bool
            if t in ('int32','int64'):return type(v)is int and -(2**(31 if t=='int32' else 63))<=v<2**(31 if t=='int32' else 63)
            if t=='float':return type(v)in (int,float) and math.isfinite(v)
            return False
        if typ.endswith('[]'):
            if not isinstance(value,list) or not all(valid(v,typ[:-2]) for v in value):raise TypesenseError('TYPESENSE_FIELD_TYPE_INVALID')
        elif not valid(value,typ):raise TypesenseError('TYPESENSE_FIELD_TYPE_INVALID')
    return result
