"""Typesense destination and bounded direct dataset reader, sharing encrypted credentials."""
import os
from dataclasses import dataclass, field
from app.integration_runtime.typesense import TypesenseDestination, endpoint, addresses
from app.connectors.registry import ConnectorSpec, register

@dataclass(frozen=True)
class TypesenseTarget:
    config: dict
    api_key: str = field(repr=False)

def make_target(body):
    return TypesenseTarget({'host':body['server_host'],'port':body.get('server_port',443),
        'https':body.get('encrypt_transport',True),'timeout':body.get('connection_timeout_seconds',10)},body.get('password',''))

def validate_target(target):
    host,port,_=endpoint(target.config,os.getenv('STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS',''))
    addresses(host,port,os.getenv('STUDIO_TYPESENSE_ALLOWED_NETWORKS',''))
    return target

def client(target):
    validate_target(target)
    return TypesenseDestination(target.config,target.api_key,os.getenv('STUDIO_TYPESENSE_ALLOWED_NETWORKS',''),
        allowed_http_endpoints=os.getenv('STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS',''))

def test_connection(target):
    return {'success':True,'data':client(target).test_connection()}

def bind_source(*args):raise ValueError('TYPESENSE_PIPELINE_SOURCE_UNSUPPORTED')

def install():
    from app.connectors.typesense_source import browse, object_exists, preview, filter_values
    register(ConnectorSpec(kind='typesense',capabilities=frozenset({'test','destination','collections','bulk_import','browse','preview','read'}),
        bind_source=bind_source,make_target=make_target,validate_target=validate_target,test_connection=test_connection,
        browse=browse,object_exists=object_exists,preview=preview,filter_values=filter_values))
