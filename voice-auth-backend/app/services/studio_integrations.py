"""Validate public source/destination references before secret resolution."""
import re
import uuid

RELATIONAL_DESTINATIONS = frozenset(('sqlserver', 'postgresql', 'azure_sql', 'mysql', 'mariadb'))

def validate_relational_destination(value):
    if set(value) != {'kind','connection_id','schema','table','mode','key_columns','mapping','batch_size'}:
        raise ValueError('DESTINATION_INVALID')
    try:
        if str(uuid.UUID(value['connection_id'])) != value['connection_id']: raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise ValueError('DESTINATION_CONNECTION_INVALID') from None
    def identifier(v):
        return isinstance(v,str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',v) is not None
    if not all(identifier(value[k]) for k in ('schema','table')):
        raise ValueError('DESTINATION_TABLE_INVALID')
    if value['schema'].lower() in ('sys','information_schema','pg_catalog','pg_toast','mysql','performance_schema','ca_studio','ca_identity','ca_studio_preview'):
        raise ValueError('DESTINATION_TABLE_INVALID')
    if value['mode'] not in ('append','upsert'): raise ValueError('DESTINATION_MODE_INVALID')
    if type(value['batch_size']) is not int or not 1 <= value['batch_size'] <= 1000:
        raise ValueError('DESTINATION_BATCH_SIZE_INVALID')
    mapping=value['mapping']; keys=value['key_columns']
    if (not isinstance(mapping,dict) or not 1<=len(mapping)<=200 or
        any(not isinstance(k,str) or not 1<=len(k)<=128 or '\x00' in k or not identifier(v) for k,v in mapping.items()) or
        len({v.casefold() for v in mapping.values()})!=len(mapping)):
        raise ValueError('DESTINATION_MAPPING_INVALID')
    if (not isinstance(keys,list) or any(not identifier(k) or k not in mapping.values() for k in keys) or
        len(set(keys))!=len(keys) or (value['mode']=='upsert' and not keys) or (value['mode']=='append' and keys)):
        raise ValueError('DESTINATION_KEY_INVALID')
    return value

def validate_destination(value):
    if isinstance(value,dict) and isinstance(value.get('kind'),str) and value['kind'] in RELATIONAL_DESTINATIONS:
        return validate_relational_destination(value)
    if not isinstance(value,dict) or set(value)!={'kind','connection_id','collection','mode','id_column','mapping','batch_size','alias'} or value['kind']!='typesense':
        raise ValueError('DESTINATION_INVALID')
    try: uuid.UUID(value['connection_id'])
    except (ValueError,TypeError,AttributeError):raise ValueError('DESTINATION_CONNECTION_INVALID') from None
    if not isinstance(value['collection'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',value['collection']):raise ValueError('DESTINATION_COLLECTION_INVALID')
    if value['mode'] not in ('create','upsert','update','full_refresh'):raise ValueError('DESTINATION_MODE_INVALID')
    if type(value['batch_size'])is not int or not 1<=value['batch_size']<=1000:raise ValueError('DESTINATION_BATCH_SIZE_INVALID')
    if not isinstance(value['id_column'],str) or not 1<=len(value['id_column'])<=128:raise ValueError('DESTINATION_ID_INVALID')
    mapping=value['mapping']
    if not isinstance(mapping,dict) or not 1<=len(mapping)<=200 or any(not isinstance(v,str) for v in mapping.values()):raise ValueError('DESTINATION_MAPPING_INVALID')
    if len(set(mapping.values()))!=len(mapping):raise ValueError('DESTINATION_MAPPING_INVALID')
    if any(not isinstance(k,str) or not 1<=len(k)<=128 or not isinstance(v,str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}',v) for k,v in mapping.items()):raise ValueError('DESTINATION_MAPPING_INVALID')
    if value['mode']=='full_refresh':
        if len(value['collection'])>90:raise ValueError('DESTINATION_COLLECTION_INVALID')
        if not isinstance(value['alias'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',value['alias']):raise ValueError('DESTINATION_ALIAS_INVALID')
    elif value['alias'] is not None:raise ValueError('DESTINATION_ALIAS_INVALID')
    return value

def bind_destinations(actor,run_id,outputs):
    from app.routes.studio_datasets_api import _target
    from app.connectors.typesense_adapter import TypesenseTarget,client
    from app.services.studio_object_access import require_access
    bound=[]
    for output in outputs:
        if 'destination' not in output:bound.append(dict(output));continue
        config=validate_destination(output['destination'])
        if config['kind']!='typesense':raise ValueError('DESTINATION_NATIVE_REQUIRED')
        require_access(actor,'CONNECTION',config['connection_id'],'execute')
        target=_target(actor,config['connection_id'])
        if not isinstance(target,TypesenseTarget):raise ValueError('TYPESENSE_CONNECTION_REQUIRED')
        adapter=client(target);schema=adapter.schema(config['collection'])
        # Full refresh is a new versioned collection, cloned from validated existing schema.
        if config['mode']=='full_refresh':
            require_access(actor,'CONNECTION',config['connection_id'],'edit')
        cloned={'name':schema['name'],'fields':[
            {key:field[key] for key in ('name','type','optional','facet','index','sort') if key in field}
            for field in schema['fields']]}
        if schema.get('default_sorting_field'):cloned['default_sorting_field']=schema['default_sorting_field']
        if config['mode']=='full_refresh':
            from app.integration_runtime.typesense import validate_schema
            validate_schema(cloned)
        bound.append({**output,'destination':{**config,'config':target.config,'api_key':target.api_key,
            'schema':cloned}})
    return bound
