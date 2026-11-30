"""Checkpoint validated BEAM metadata and stage inactive local schedules."""
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

from psycopg.types.json import Jsonb

import c1_studio_final_native_one_pass as preview


def import_actor(conn):
    actor = preview.scalar(conn,"""
        SELECT u.user_id::text FROM ca_identity.user_account u
        WHERE lower(u.username)='ronald' AND u.is_active AND NOT u.is_locked
          AND EXISTS (
              SELECT 1 FROM ca_identity.user_group_member m JOIN ca_identity.user_group g
                  ON g.group_id=m.group_id AND g.is_active
              JOIN ca_studio.object_admin_group a ON a.group_id=g.group_id WHERE m.user_id=u.user_id
          )
    """)
    if not actor:
        preview.halt('BEAM_IMPORT_ACTOR_UNVERIFIED')
    return actor


def source_context(conn):
    actor = import_actor(conn)
    objects = conn.execute("""
        SELECT c.object_type AS kind,c.object_id::text AS id,c.object_name AS name,
               c.current_version AS catalog_version,o.owner_user_id::text AS owner,
               d.document->'definition' AS definition,(d.document->>'source_version')::integer AS source_version,
               m.connector_type,q.query_text,source.current_version AS connection_version
        FROM ca_studio.object_catalog c
        JOIN ca_studio.object_owner o USING (object_type,object_id)
        LEFT JOIN ca_studio.object_document d ON (d.object_type,d.object_id,d.version)=
            (c.object_type,c.object_id,c.current_version)
        LEFT JOIN ca_studio.dataset_source_binding b ON c.object_type='DATASET' AND b.dataset_id=c.object_id
        LEFT JOIN ca_studio.connection_metadata m ON m.connection_id=b.connection_id
        LEFT JOIN ca_studio.object_catalog source ON source.object_type='CONNECTION' AND source.object_id=b.connection_id
        LEFT JOIN ca_studio.dataset_query_definition q ON q.dataset_id=b.dataset_id
        WHERE (c.object_type='CONNECTION' AND c.object_status='REKEY_REQUIRED')
           OR (c.object_type IN ('DATASET','PIPELINE','SCHEDULE','CHART') AND c.object_status='SHADOW_CATALOG_ONLY')
        ORDER BY c.object_type,c.object_id
    """).fetchall()
    shares = defaultdict(list)
    for row in conn.execute("""
        SELECT object_type,object_id::text,principal_type,principal_id::text,access_role
        FROM ca_studio.object_share ORDER BY object_type,object_id,principal_type,principal_id
    """):
        shares[(row.pop('object_type'),row.pop('object_id'))].append(row)
    for item in objects:
        text = item.pop('query_text')
        item['query_digest'] = hashlib.sha256(text.encode()).hexdigest() if text is not None else None
        item['shares'] = shares[(item['kind'],item['id'])]
    return {'actor':actor,'objects':objects}


def read_beam_metadata(request):
    env = {**os.environ,'STUDIO_DATASET_ROW_ACCESS_DRAFTS_ENABLED':'true',
           'STUDIO_DATASET_QUERY_METADATA_ENABLED':'true','CORE_API_TIMEOUT':'10'}
    for key in ('C1_STUDIO_MAIN_ADMIN_PASSWORD','CORE_IDENTITY_PG_PASSWORD','C1_PIPELINE_WORKER_PASSWORD'):
        env.pop(key,None)
    process = subprocess.run(
        [str(preview.PYTHON),'-m','app.services.studio_native_beam_verification'],
        cwd=preview.BACKEND,env=env,input=json.dumps(request),stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,text=True,timeout=180,check=False)
    try:
        result = json.loads(process.stdout)
    except (ValueError,TypeError):
        preview.halt('BEAM_VERIFICATION_RESPONSE_INVALID')
    if process.returncode or not isinstance(result,dict):
        preview.halt('BEAM_VERIFICATION_RESPONSE_INVALID')
    if result.get('success') is not True:
        code = result.get('code')
        preview.halt(code if isinstance(code,str) and re.fullmatch(r'BEAM_[A-Z_]+',code)
                     else 'BEAM_METADATA_VERIFICATION_UNAVAILABLE')
    return result


def schedule_handoff_status(password):
    with preview.connect('postgres',password) as conn:
        actor, scope = schedule_pause_scope(conn)
    expected = {item['id']: item['definition'] for item in scope}
    request = {'mode':'schedule_handoff_status','actor':actor,'definitions':expected}
    for attempt in range(3):
        try:
            result = read_beam_metadata(request)
            break
        except preview.Blocked as error:
            if str(error)!='BEAM_SCHEDULE_STATUS_UNAVAILABLE' or attempt==2:
                raise
    status = result.get('schedule_status')
    if (not isinstance(status,dict) or status.get('total')!=len(expected)
            or type(status.get('enabled')) is not int or not 0<=status['enabled']<=len(expected)):
        preview.halt('BEAM_SCHEDULE_STATUS_RESPONSE_INVALID')
    if not status['enabled']:
        jobs = status.get('jobs_observed')
        if (not isinstance(jobs,dict) or set(jobs) != {'PIPELINE','STORED'}
                or any(count is not None and (type(count) is not int or count < 0) for count in jobs.values())):
            preview.halt('BEAM_TARGET_JOB_STATUS_RESPONSE_INVALID')
    return status


def schedule_pause_scope(conn):
    actor = import_actor(conn)
    rows = conn.execute("""
        SELECT c.object_id::text AS id,c.current_version,owner.owner_user_id::text AS owner_id,
               proof.source_payload->'definition' AS definition,proof.source_payload->'source_enabled' AS source_enabled
        FROM ca_studio.object_catalog c
        JOIN ca_studio.object_owner owner USING (object_type,object_id)
        JOIN ca_studio.beam_verified_object proof USING (object_type,object_id)
        JOIN ca_studio.scheduler_state s ON s.schedule_id=c.object_id
        WHERE c.object_type='SCHEDULE' AND c.object_status='SHADOW_CATALOG_ONLY'
          AND c.current_version=proof.catalog_version AND proof.source_payload ? 'access'
          AND s.schedule_definition=proof.source_payload->'definition'
          AND NOT s.enabled AND s.next_fire_at IS NULL AND s.last_fire_at IS NULL
        ORDER BY c.object_id
    """).fetchall()
    if len(rows)!=preview.TYPES['SCHEDULE'] or any(
        item['owner_id']!=actor or type(item['source_enabled']) is not bool for item in rows
    ):
        preview.halt('BEAM_SCHEDULE_PAUSE_SCOPE_UNVERIFIED')
    return actor,rows


def pause_beam_schedules(password):
    with preview.connect('postgres',password) as conn:
        actor, scope = schedule_pause_scope(conn)
    result = read_beam_metadata({'mode':'pause_schedules','actor':actor,
                                 'definitions':{item['id']:item['definition'] for item in scope}})
    status = result.get('schedule_status')
    if (not isinstance(status,dict) or status.get('total')!=len(scope)
            or type(status.get('enabled')) is not int or type(status.get('paused')) is not int
            or not 0<=status['enabled']<=len(scope) or not 0<=status['paused']<=len(scope)):
        preview.halt('BEAM_SCHEDULE_PAUSE_RESPONSE_INVALID')
    print(f"BEAM_SCHEDULE_PAUSE total={len(scope)} paused={status['paused']} enabled={status['enabled']}",flush=True)
    print(f"BEAM_TARGET_JOBS_OBSERVED {json.dumps(status.get('jobs_observed'),sort_keys=True)}",flush=True)
    if status['enabled']:
        preview.halt('BEAM_SCHEDULE_PAUSE_INCOMPLETE')
    if any(item['source_enabled'] for item in scope):
        preview.backup(password)
        with preview.connect('postgres',password,readonly=False) as conn:
            conn.execute("LOCK TABLE ca_studio.object_catalog,ca_studio.object_owner,ca_studio.scheduler_state IN SHARE MODE")
            conn.execute("LOCK TABLE ca_studio.beam_verified_object IN SHARE ROW EXCLUSIVE MODE")
            if schedule_pause_scope(conn)!=(actor,scope):
                preview.halt('BEAM_SCHEDULE_PAUSE_LOCAL_SCOPE_CHANGED')
            for item in scope:
                conn.execute("""UPDATE ca_studio.beam_verified_object
                    SET source_payload=jsonb_set(source_payload,'{source_enabled}','false'),verified_at=clock_timestamp()
                    WHERE object_type='SCHEDULE' AND object_id=%s::uuid AND catalog_version=%s""",
                    (item['id'],item['current_version']))
    print(f'PASS BEAM_SCHEDULE_PAUSE_CHECKPOINT schedules={len(scope)} native_enabled=0',flush=True)


def collect(password):
    with preview.connect('postgres',password) as conn:
        context = source_context(conn)
    result = read_beam_metadata(context)
    rows = result.get('rows')
    expected = {(item['kind'],item['id'],item['catalog_version']) for item in context['objects']}
    if (not isinstance(rows,list) or len(rows)!=len(expected) or
            {(row['kind'],row['id'],row['catalog_version']) for row in rows
             if isinstance(row,dict) and isinstance(row.get('payload'),dict)} != expected):
        preview.halt('BEAM_VERIFICATION_COVERAGE_INCOMPLETE')
    verify_parquet_manifests(rows)
    counts = dict(sorted(Counter(row['kind'] for row in rows).items()))
    graphs = dict(sorted(Counter(row['payload']['native_graph'] for row in rows if row['kind']=='PIPELINE').items()))
    configurations = [row for row in rows if row['kind']=='SCHEDULE']
    historical = sum(len(row['payload']['pinned_revisions']) for row in rows if row['kind']=='PIPELINE')
    jobs = sum(len(row['payload']['jobs']) for row in rows if row['kind']=='PIPELINE')
    print(f'PASS LIVE_BEAM_METADATA {counts}',flush=True)
    print(f'BEAM_PIPELINE_COMPATIBILITY {graphs} referenced_historical_versions={historical}',flush=True)
    print(f'BEAM_TERMINAL_PIPELINE_HISTORY {jobs}',flush=True)
    print(f'BEAM_SCHEDULE_SOURCE_ENABLED {sum(row["payload"]["source_enabled"] for row in configurations)}',flush=True)
    return context,rows


def collect_stored_snapshots(password):
    with preview.connect('postgres',password) as conn:
        context = source_context(conn)
    stored = [item for item in context['objects'] if item['kind']=='DATASET'
              and (item['definition'] or {}).get('access_mode')=='STORED']
    rows = read_beam_metadata({'mode':'stored_snapshots','actor':context['actor'],'objects':stored}).get('rows')
    expected = {(item['id'],item['catalog_version']) for item in stored}
    if (not isinstance(rows,list) or len(rows)!=len(expected)
            or {(row['id'],row['catalog_version']) for row in rows
                if isinstance(row,dict) and row.get('kind')=='DATASET'
                and isinstance(row.get('payload'),dict)
                and isinstance(row['payload'].get('stored_snapshot'),dict)} != expected):
        preview.halt('BEAM_STORED_VERIFICATION_COVERAGE_INCOMPLETE')
    verify_parquet_manifests(rows)
    return context,rows


def pending_stored_snapshots(conn,plan):
    context,rows = plan
    if source_context(conn) != context:
        preview.halt('LOCAL_CATALOG_CHANGED_DURING_BEAM_VERIFICATION')
    changes = []
    for row in rows:
        proof = preview.scalar(conn,"""SELECT (SELECT source_payload FROM ca_studio.beam_verified_object
            WHERE object_type='DATASET' AND object_id=%s::uuid AND catalog_version=%s)""",
            (row['id'],row['catalog_version']))
        live = row['payload']
        if proof is None or any(field not in live or live[field] != proof.get(field)
                                for field in ('access','pdp','source_digest')):
            continue
        previous = proof.get('stored_snapshot') or {}
        incoming = live['stored_snapshot']
        if (previous.get('status')=='PARQUET_MANIFEST_VERIFIED' and incoming.get('status') in (
                'STORED_SNAPSHOT_SOURCE_UNAVAILABLE','LOCAL_PARQUET_CHECK_UNAVAILABLE',
                'LOCAL_PARQUET_ROOT_UNAVAILABLE','PARQUET_ARTIFACT_UNAVAILABLE')):
            continue
        if incoming != previous:
            changes.append((Jsonb(live['stored_snapshot']),row['id'],row['catalog_version']))
    return changes


def persist_stored_snapshots(conn,plan):
    conn.execute("LOCK TABLE ca_studio.beam_verified_object IN SHARE ROW EXCLUSIVE MODE")
    conn.execute("""LOCK TABLE ca_studio.object_catalog,ca_studio.object_owner,ca_studio.object_share,
        ca_studio.dataset_source_binding,ca_studio.dataset_query_definition IN SHARE MODE""")
    changes = pending_stored_snapshots(conn,plan)
    for change in changes:
        conn.execute("""UPDATE ca_studio.beam_verified_object
            SET source_payload=jsonb_set(source_payload,'{stored_snapshot}',%s)
            WHERE object_type='DATASET' AND object_id=%s::uuid AND catalog_version=%s""",change)
    print(f'PASS BEAM_STORED_SNAPSHOT_CHECKPOINT updated={len(changes)}',flush=True)


PARQUET_MANIFEST_PROBE = """
import json
import sys
from parquet_reader import output_index, validate_request, OutputError

root, references = json.load(sys.stdin)
states = []
for item in references:
    try:
        run, node, _ = validate_request({'run_id':item['run_id'],'node_id':item['node_id'],'page':1})
        schema, _, count = output_index(root, run, node)
        if (item['schema'] is None or schema == item['schema']) and count == item['row_count']:
            states.append({'status':'PARQUET_MANIFEST_VERIFIED','schema':schema})
        else:
            states.append({'status':'BEAM_PARQUET_METADATA_MISMATCH'})
    except OutputError as exc:
        states.append({'status':str(exc)})
    except (OSError, ValueError, TypeError):
        states.append({'status':'PARQUET_ARTIFACT_UNAVAILABLE'})
print(json.dumps(states))
"""


def verify_parquet_manifests(rows):
    # Use the existing reader to validate paths, manifests and Parquet footers
    # in its own environment. The probe does not read any row groups.
    from dotenv import dotenv_values

    charts = [row['payload']['parquet'] for row in rows
              if row['kind']=='CHART' and 'parquet' in row['payload']]
    stored = [row['payload']['stored_snapshot'] for row in rows
              if row['kind']=='DATASET' and 'stored_snapshot' in row['payload']]
    artifacts = charts + stored
    if not artifacts:
        return
    candidates = [artifact for artifact in artifacts if artifact['status']=='BEAM_OUTPUT_VERIFIED']
    if candidates:
        config = dotenv_values(preview.ROOT/'.env.spark.local')
        root = Path(os.getenv('STUDIO_BATCH_STORAGE_ROOT') or config.get('STUDIO_PARQUET_HOST_PATH') or '').expanduser()
        worker = preview.ROOT/'data-studio-worker'
        states = [{'status':'LOCAL_PARQUET_ROOT_UNAVAILABLE'}] * len(candidates)
        if root.is_absolute() and root.is_dir():
            try:
                result = subprocess.run(
                    [str(worker/'.venv/bin/python'),'-c',PARQUET_MANIFEST_PROBE],cwd=worker/'reader',
                    input=json.dumps([str(root),[artifact['reference'] for artifact in candidates]]),
                    env={'PATH':os.defpath},text=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                    timeout=45,check=True,
                )
                states = json.loads(result.stdout)
                if not isinstance(states,list) or len(states)!=len(candidates) or any(
                    not isinstance(state,dict) or state.get('status') not in (
                        'PARQUET_MANIFEST_VERIFIED','PARQUET_OUTPUT_NOT_FOUND','PARQUET_ARTIFACT_INVALID',
                        'PARQUET_ARTIFACT_UNAVAILABLE','BEAM_PARQUET_METADATA_MISMATCH')
                    or (state['status']=='PARQUET_MANIFEST_VERIFIED' and not isinstance(state.get('schema'),dict))
                    for state in states):
                    raise ValueError('PARQUET_MANIFEST_PROBE_RESPONSE_INVALID')
            except (OSError,subprocess.SubprocessError,ValueError,TypeError):
                states = [{'status':'LOCAL_PARQUET_CHECK_UNAVAILABLE'}] * len(candidates)
        for artifact,state in zip(candidates,states,strict=True):
            status = state['status']
            artifact['status'] = status
            reference = artifact['reference']
            if status == 'PARQUET_MANIFEST_VERIFIED':
                reference['schema'] = state['schema']
            schema = reference.get('schema')
            if schema is not None:
                canonical = json.dumps(schema,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
                reference['schema_digest'] = hashlib.sha256(canonical).hexdigest()
            if status != 'PARQUET_MANIFEST_VERIFIED':
                reference.pop('schema',None)
    for label, selected in (('BEAM_CHART_PARQUET_MANIFESTS',charts),('BEAM_STORED_PARQUET_MANIFESTS',stored)):
        if selected:
            print(f"{label} {dict(sorted(Counter(a['status'] for a in selected).items()))}",flush=True)


def checkpoints_current(conn,rows):
    expected = {(row['kind'],row['id']):(row['catalog_version'],checkpoint_payload(row)) for row in rows}
    saved = {(row['object_type'],row['object_id']):(row['catalog_version'],row['source_payload'])
             for row in conn.execute("""SELECT object_type,object_id::text,catalog_version,source_payload
                 FROM ca_studio.beam_verified_object""")}
    if any(saved.get(key)!=value for key,value in expected.items()):
        return False
    for row in rows:
        if row['kind']=='PIPELINE':
            if any(not job_history_matches(conn,job) for job in row['payload']['jobs']):
                return False
        if row['kind']!='SCHEDULE':
            continue
        state = conn.execute("""SELECT target_type,target_id::text,schedule_definition,enabled,next_fire_at,last_fire_at
            FROM ca_studio.scheduler_state WHERE schedule_id=%s::uuid""",(row['id'],)).fetchone()
        definition = row['payload']['definition']
        target_kind = 'DATASET' if definition['target_type']=='STORED' else 'PIPELINE'
        if state != {'target_type':target_kind,'target_id':definition['target_id'],'schedule_definition':definition,
                     'enabled':False,'next_fire_at':None,'last_fire_at':None}:
            return False
    return True


def checkpoint_payload(row):
    return {key:value for key,value in row['payload'].items() if key!='jobs'}


def job_history_matches(conn,job):
    row = conn.execute("""SELECT run_id::text,pipeline_id::text,version,status,created_at,started_at,finished_at,error_code
        FROM ca_studio.beam_pipeline_job_history WHERE run_id=%s::uuid""",(job['run_id'],)).fetchone()
    expected = dict(job)
    for field in ('created_at','started_at','finished_at'):
        if expected[field] is not None:
            expected[field] = datetime.fromisoformat(expected[field])
    return row==expected


def persist(conn,plan):
    context,rows = plan
    conn.execute("""LOCK TABLE ca_studio.object_owner, ca_studio.object_share,
        ca_studio.dataset_source_binding, ca_studio.dataset_query_definition IN SHARE MODE""")
    if source_context(conn) != context:
        preview.halt('LOCAL_CATALOG_CHANGED_DURING_BEAM_VERIFICATION')
    for row in rows:
        kind,identifier,payload = row['kind'],row['id'],row['payload']
        if kind=='PIPELINE':
            for job in payload['jobs']:
                conn.execute("""INSERT INTO ca_studio.beam_pipeline_job_history
                    (run_id,pipeline_id,version,status,created_at,started_at,finished_at,error_code)
                    VALUES (%(run_id)s::uuid,%(pipeline_id)s::uuid,%(version)s,%(status)s,%(created_at)s::timestamptz,
                            %(started_at)s::timestamptz,%(finished_at)s::timestamptz,%(error_code)s)
                    ON CONFLICT (run_id) DO NOTHING""",job)
                if not job_history_matches(conn,job):
                    preview.halt('BEAM_PIPELINE_HISTORY_CONFLICT')
        if kind=='SCHEDULE':
            definition = payload['definition']
            target_kind = 'DATASET' if definition['target_type']=='STORED' else 'PIPELINE'
            prior = conn.execute("""SELECT enabled,next_fire_at,last_fire_at FROM ca_studio.scheduler_state
                WHERE schedule_id=%s::uuid FOR UPDATE""",(identifier,)).fetchone()
            if prior is not None and (any(prior.values()) or not preview.scalar(conn,"""
                SELECT EXISTS (SELECT 1 FROM ca_studio.beam_verified_object
                    WHERE object_type='SCHEDULE' AND object_id=%s::uuid)""",(identifier,))):
                preview.halt('UNEXPECTED_IMPORTED_SCHEDULE_RUNTIME_STATE')
            if not preview.scalar(conn,"""SELECT EXISTS (SELECT 1 FROM ca_studio.object_catalog
                WHERE object_type=%s AND object_id=%s::uuid)""",(target_kind,definition['target_id'])):
                preview.halt('IMPORTED_SCHEDULE_TARGET_MISSING')
            if not preview.scalar(conn,"SELECT ca_studio.c1_native_schedule_next_fire(%s,now()) IS NOT NULL",
                                  (Jsonb(definition),)):
                preview.halt('IMPORTED_SCHEDULE_RECURRENCE_UNSUPPORTED')
            conn.execute("""INSERT INTO ca_studio.scheduler_state
                (schedule_id,target_type,target_id,schedule_definition,enabled)
                VALUES(%s::uuid,%s,%s::uuid,%s,false)
                ON CONFLICT (schedule_id) DO UPDATE SET target_type=excluded.target_type,target_id=excluded.target_id,
                    schedule_definition=excluded.schedule_definition
                WHERE ca_studio.scheduler_state.schedule_definition IS DISTINCT FROM excluded.schedule_definition
                    OR ca_studio.scheduler_state.target_id IS DISTINCT FROM excluded.target_id
                    OR ca_studio.scheduler_state.target_type IS DISTINCT FROM excluded.target_type""",
                (identifier,target_kind,definition['target_id'],Jsonb(definition)))
        changed = conn.execute("""INSERT INTO ca_studio.beam_verified_object
            (object_type,object_id,catalog_version,source_payload) VALUES(%s,%s::uuid,%s,%s)
            ON CONFLICT (object_type,object_id) DO UPDATE SET catalog_version=excluded.catalog_version,
                source_payload=excluded.source_payload,verified_at=now()
            WHERE (ca_studio.beam_verified_object.catalog_version,ca_studio.beam_verified_object.source_payload)
                  IS DISTINCT FROM (excluded.catalog_version,excluded.source_payload)""",
            (kind,identifier,row['catalog_version'],Jsonb(checkpoint_payload(row)))).rowcount
        if changed:
            conn.execute("""INSERT INTO ca_studio.change_audit(action,object_type,object_id,result_code)
                VALUES('VERIFY_BEAM_METADATA',%s,%s::uuid,'STAGED')""",(kind,identifier))
    if not checkpoints_current(conn,rows):
        preview.halt('BEAM_METADATA_CHECKPOINT_POSTCHECK_FAILED')
    print(f'PASS BEAM_METADATA_CHECKPOINT objects={len(rows)} inactive_schedules={sum(row["kind"]=="SCHEDULE" for row in rows)}',
          flush=True)
