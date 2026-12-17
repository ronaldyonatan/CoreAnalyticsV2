"""Orchestrate one historical comparison using an injected lease-aware store.

This module deliberately neither claims permissions nor publishes snapshots by
itself. The store must atomically claim work, pin both artifacts, verify their
manifests, and compare-and-swap the policy generation on completion.
"""
import logging

from historical_diff import compare_historical


log = logging.getLogger('historical_validation')
_SETUP_CODES = {
    'VALIDATION_KEY_INVALID', 'VALIDATION_COLUMN_INVALID', 'VALIDATION_CUTOFF_INVALID',
    'VALIDATION_SNAPSHOT_INCOMPLETE', 'VALIDATION_SCHEMA_CHANGED',
    'VALIDATION_DATE_TYPE_INVALID', 'VALIDATION_NULL_KEY_OR_DATE', 'VALIDATION_DUPLICATE_KEY',
    'VALIDATION_VERSION_MISMATCH', 'VALIDATION_OUTPUT_INVALID', 'VALIDATION_LOCK_INVALID',
    'PARQUET_ARTIFACT_INVALID', 'PARQUET_OUTPUT_NOT_FOUND', 'PARQUET_REQUEST_INVALID',
}


def process_one(store):
    job = store.claim()
    if job is None:
        return False
    if job.get('mode') == 'setup':
        stage = 'snapshot'
        try:
            with store.pinned_artifacts(job) as (active, candidate):
                stage = 'baseline'
                compare_historical(active,candidate,job['keys'],job['date_column'],job['cutoff'],limit=1)
                stage = 'activation'
                if not store.setup_finish(job,True):
                    log.warning('Setup rejected dataset=%s generation=%s stage=%s',
                                job.get('dataset_id'), job['generation'], stage)
        except Exception as exc:
            # Raw DuckDB, OSS and PostgreSQL errors may include rows, SQL or credentials.
            code = exc.args[0] if isinstance(exc, ValueError) and exc.args else None
            if not isinstance(code, str) or code not in _SETUP_CODES:
                code = type(exc).__name__
            log.error('Setup failed dataset=%s generation=%s stage=%s code=%s',
                      job.get('dataset_id'), job['generation'], stage, code)
            store.setup_finish(job,False)
        return True
    review = None
    commit_started = False
    try:
        # Artifact resolution is a trusted store operation; never accept paths
        # or comparison counts from a browser request.
        with store.pinned_artifacts(job) as (active, candidate), store.staged_audit(job) as audit:
            review = store.build_review(job, active, candidate, audit.path)
            counts = review['counts']
            # The store must attach the staged audit and counts in the same
            # generation/lease CAS. On false, the context discards the file.
            audit.commit_started = True
            commit_started = True
            if store.complete(job, counts, audit, review):
                audit.attached = True
                if not sum(counts.values()) and review.get('materialized', True): store.discard_review(review)
            else:
                audit.discard = True
                if review.get('materialized', True): store.discard_review(review)
    except Exception as exc:
        if review is not None and review.get('materialized', True) and not commit_started:
            store.discard_review(review)
        # Do not interpret a failed scan as no changes. The store's fail method
        # must also use the claimed generation and preserve the active snapshot.
        store.fail(job, type(exc).__name__)
    return True
