"""Native destination adapter registry: public references -> private driver bindings."""
import os
from app.services.studio_integrations import validate_destination, RELATIONAL_DESTINATIONS


def _typesense(config, target):
    from app.connectors.typesense_adapter import client, _policies, trial_typesense_endpoints
    if config['mode'] not in ('create','upsert'):
        raise ValueError('DESTINATION_MODE_INVALID')
    if any(v=='id' and k!=config['id_column'] for k,v in config['mapping'].items()):
        raise ValueError('DESTINATION_MAPPING_INVALID')
    with trial_typesense_endpoints(filter(None,os.getenv('C1_STUDIO_NATIVE_TYPESENSE_ENDPOINTS','').split(',')),
          http_endpoints=filter(None,os.getenv('C1_STUDIO_NATIVE_TYPESENSE_HTTP_ENDPOINTS','').split(','))):
        adapter=client(target)
        schema=adapter.schema(config['collection'])
        networks,http=_policies(target)
    if schema.get('name')!=config['collection'] or not isinstance(schema.get('fields'),list):
        raise ValueError('DESTINATION_COLLECTION_INVALID')
    cloned={'name':schema['name'],'fields':[{k:field[k] for k in ('name','type','optional','facet','index','sort') if k in field} for field in schema['fields']]}
    return {**config,'config':target.config,'api_key':target.api_key,'schema':cloned,
            'allowed_networks':networks,'allowed_http_endpoints':http}


def _relational(config, target):
    from app.connectors.registry import resolve
    kind=config['kind']
    host,address=resolve(kind).validate_target(target)
    if kind in ('mysql','mariadb') and config['schema']!=target.database:
        raise ValueError('DESTINATION_TABLE_INVALID')
    # Keep the validated numeric address for the actual socket. No second DNS lookup.
    transport={'host':host,'address':address,'port':target.port,'database':target.database,
        'username':target.username,'password':target.password,'encrypt':target.encrypt,
        'trust_server_certificate':target.trust_server_certificate,'timeout':target.timeout}
    if kind=='postgresql':
        tls=tuple(os.getenv(f'C1_STUDIO_NATIVE_POSTGRES_TLS_{k}') for k in ('ENDPOINT','NAME','CA'))
        if target.encrypt and all(tls) and host==address and f'{address}:{target.port}'==tls[0]:
            transport.update(tls_name=tls[1],tls_ca=tls[2])
    return {**config,'target':transport}


DESTINATION_ADAPTERS={'typesense':_typesense,**dict.fromkeys(RELATIONAL_DESTINATIONS,_relational)}


def bind_native_destinations(outputs, resolve_envelope):
    from app.connectors.registry import resolve
    from app.routes.c1_studio_native_connections_api import _runtime_body
    bound=[]
    for output in outputs:
        if 'destination' not in output:
            bound.append(dict(output));continue
        config=validate_destination(output['destination'])
        envelope=resolve_envelope(config['connection_id'])
        if envelope.get('target',{}).get('connector_type')!=config['kind']:
            raise ValueError('DESTINATION_CONNECTION_INVALID')
        target=resolve(config['kind']).make_target(_runtime_body(envelope,config['connection_id']))
        bound.append({**output,'destination':DESTINATION_ADAPTERS[config['kind']](config,target)})
    return bound
