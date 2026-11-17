"""Fail-closed helpers for protected datasets used in materialized pipelines.

Used by PipelineStore.output. The pipeline version must be the immutable
version that produced the output, never the current editable graph.
"""
import uuid

from app.services.studio_row_access_policy import RowAccessPolicyError


def output_dataset_lineage(graph, output_id):
    if not isinstance(graph,dict) or not isinstance(output_id,str):
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
    sources, nodes, outputs = graph.get('sources'), graph.get('nodes'), graph.get('outputs')
    if not all(isinstance(items,list) for items in (sources,nodes,outputs)):
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
    by_id={}
    for item in sources + nodes:
        if not isinstance(item,dict) or not isinstance(item.get('id'),str) or item['id'] in by_id:
            raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
        by_id[item['id']]=item
    source_ids={item['id'] for item in sources}
    matches=[item for item in outputs if isinstance(item,dict) and item.get('id')==output_id]
    if len(matches)!=1 or not isinstance(matches[0].get('input'),dict):
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
    visiting, completed, datasets = set(),set(),set()
    def walk(identifier):
        if not isinstance(identifier,str) or identifier not in by_id or identifier in visiting:
            raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
        if identifier in completed: return
        visiting.add(identifier); item=by_id[identifier]
        if identifier in source_ids:
            if item.get('kind')=='dataset':
                try: datasets.add(str(uuid.UUID(str(item['dataset_id']))))
                except (KeyError,ValueError,TypeError,AttributeError):
                    raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE') from None
            elif item.get('kind') not in ('fixed','file'):
                raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
        else:
            inputs=item.get('inputs')
            if not isinstance(inputs,list) or not inputs:
                raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
            for edge in inputs:
                if not isinstance(edge,dict): raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
                walk(edge.get('node'))
        visiting.remove(identifier);completed.add(identifier)
    walk(matches[0]['input'].get('node'))
    return frozenset(datasets)


def require_unprotected_output(actor, record, pipeline_store, resolver):
    """Block a derived output when any source is protected or cannot be checked."""
    if not isinstance(record,dict) or type(record.get('version')) is not int or record['version']<1:
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
    try:
        pipeline_id=str(uuid.UUID(str(record['pipeline_id'])))
        saved=pipeline_store.get(actor,pipeline_id,record['version'])
        graph=saved['document']['graph']
        datasets=output_dataset_lineage(graph,record['output_node_id'])
        for dataset_id in datasets:
            protected = resolver(actor,dataset_id,pipeline_id,record['version'])
            if type(protected) is not bool:
                raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE')
            if protected:
                raise RowAccessPolicyError('ROW_ACCESS_DERIVED_OUTPUT_BLOCKED')
    except RowAccessPolicyError:
        raise
    except Exception:
        raise RowAccessPolicyError('ROW_ACCESS_LINEAGE_UNAVAILABLE') from None
