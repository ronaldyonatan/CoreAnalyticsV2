"""Typesense destination and bounded direct dataset reader, sharing encrypted credentials."""
import os
import ipaddress
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from app.integration_runtime.typesense import TypesenseDestination, endpoint, addresses
from app.connectors.registry import ConnectorSpec, register

_trial_endpoints = ContextVar('studio_trial_typesense_endpoints', default=(frozenset(), frozenset()))

@contextmanager
def trial_typesense_endpoints(endpoints, *, http_endpoints=()):
    """Allow only explicit private IPv4 endpoints in the current trial request."""
    def checked(items):
        result = set()
        for item in items:
            try:
                host, raw_port = item.split(':')
                ip = ipaddress.IPv4Address(host)
                port = int(raw_port)
                if str(ip) != host or str(port) != raw_port or not 1 <= port <= 65535 or not any(
                    ip in ipaddress.ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')
                ): raise ValueError()
                result.add((host, port))
            except (ValueError, AttributeError):
                raise ValueError('TYPESENSE_TRIAL_ENDPOINT_INVALID') from None
        return frozenset(result)
    permitted, plaintext = checked(endpoints), checked(http_endpoints)
    if not plaintext <= permitted:
        raise ValueError('TYPESENSE_TRIAL_ENDPOINT_INVALID')
    token = _trial_endpoints.set((permitted, plaintext))
    try: yield
    finally: _trial_endpoints.reset(token)

def _policies(target):
    networks = os.getenv('STUDIO_TYPESENSE_ALLOWED_NETWORKS','')
    http = os.getenv('STUDIO_TYPESENSE_HTTP_ALLOWED_ENDPOINTS','')
    permitted, plaintext = _trial_endpoints.get()
    host, port = target.config.get('host'), target.config.get('port', 443)
    if (host, port) in permitted:
        networks = ','.join(filter(None, (networks, f'{host}/32')))
    if (host, port) in plaintext:
        http = ','.join(filter(None, (http, f'{host}:{port}')))
    return networks, http

@dataclass(frozen=True)
class TypesenseTarget:
    config: dict
    api_key: str = field(repr=False)

def make_target(body):
    return TypesenseTarget({'host':body['server_host'],'port':body.get('server_port',443),
        'https':body.get('encrypt_transport',True),'timeout':body.get('connection_timeout_seconds',10)},body.get('password',''))

def validate_target(target):
    networks,http = _policies(target)
    host,port,_=endpoint(target.config,http)
    addresses(host,port,networks)
    return target

def client(target):
    validate_target(target)
    networks,http = _policies(target)
    return TypesenseDestination(target.config,target.api_key,networks,allowed_http_endpoints=http)

def test_connection(target):
    return {'success':True,'data':client(target).test_connection()}

def bind_source(*args):raise ValueError('TYPESENSE_PIPELINE_SOURCE_UNSUPPORTED')

def install():
    from app.connectors.typesense_source import browse, object_exists, preview, filter_values
    register(ConnectorSpec(kind='typesense',capabilities=frozenset({'test','destination','collections','bulk_import','browse','preview','read'}),
        bind_source=bind_source,make_target=make_target,validate_target=validate_target,test_connection=test_connection,
        browse=browse,object_exists=object_exists,preview=preview,filter_values=filter_values))
