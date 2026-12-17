FROM python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
RUN pip install --no-cache-dir pyarrow==20.0.0 duckdb==2.0.0 Flask==3.1.2 gunicorn==23.0.0 psycopg[binary]==3.3.8 \
    alibabacloud-oss-v2==1.4.2 alibabacloud-credentials==1.0.12
WORKDIR /opt/reader
COPY parquet_reader.py chart_aggregate_duckdb.py chart_panels.py chart_calculated_columns.py historical_diff.py historical_source_union.py historical_window_candidate.py historical_window_artifact.py historical_window_schedule.py historical_review_artifact.py historical_artifact_lock.py historical_retention.py historical_validation_worker.py historical_audit_storage.py historical_validation_store.py historical_validation_main.py server.py oss_parquet_storage.py ./
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 STUDIO_BATCH_STORAGE_ROOT=/var/lib/coreanalytics/parquet
ENTRYPOINT ["python3", "server.py"]
