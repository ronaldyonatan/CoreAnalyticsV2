"""Register native Data Studio routes and their write fence."""
import os

from flask import jsonify, request


def register_native_studio(app):
    from app.routes.c1_studio_native_access_api import native_access_bp
    from app.routes.c1_studio_native_connections_api import native_connections_bp
    from app.routes.c1_studio_native_pipeline_draft_api import pipeline_drafts_bp
    from app.routes.c1_studio_native_outputs_api import native_outputs_bp
    from app.routes.c1_studio_native_chart_query_api import native_chart_query_bp
    from app.routes.c1_studio_native_chart_api import native_chart_bp
    from app.routes.c1_studio_native_dashboard_api import native_dashboard_bp
    from app.routes.c1_studio_native_schedule_api import native_schedule_bp
    from app.routes.c1_studio_native_preview_api import c1_studio_native_preview_bp
    from app.routes.studio_historical_validation_api import historical_validation_bp, validation

    from app.routes.user_appearance_api import user_appearance_bp
    app.register_blueprint(user_appearance_bp)
    app.register_blueprint(c1_studio_native_preview_bp)
    app.register_blueprint(native_access_bp)
    app.register_blueprint(native_connections_bp)
    app.register_blueprint(pipeline_drafts_bp)
    app.register_blueprint(native_outputs_bp)
    app.register_blueprint(native_chart_query_bp)
    app.register_blueprint(native_chart_bp)
    app.register_blueprint(native_dashboard_bp)
    app.register_blueprint(native_schedule_bp)
    app.register_blueprint(historical_validation_bp)
    if os.getenv('CORE_LOCAL_ORGANIZATIONS') == 'YES_LOCAL_ONLY' and os.getenv('CORE_IDENTITY_PG_HOST') == 'postgres-db':
        from app.routes.local_organizations import org_bp
        if os.getenv('CORE_LOCAL_STUDIO_BRIDGE') == 'YES_LOCAL_ONLY':
            from app.routes import local_studio_bridge
            from app.routes.local_saas_admin import admin_bp
            app.register_blueprint(admin_bp)
        app.register_blueprint(org_bp)
    elif (os.getenv('CORE_PG_POOL_PROFILE')=='production'
          and os.getenv('CORE_PG_POOL_SERVICE')=='voice-auth'
          and os.getenv('STUDIO_PARQUET_STORAGE')=='oss'):
        from app.routes.organization_registry import registry_bp
        app.register_blueprint(registry_bp)
    if os.getenv('CORE_DATA_ALERTS') in ('YES_LOCAL_ONLY','oss'):
        from app.routes.data_notifications_api import notifications_bp
        app.register_blueprint(notifications_bp)
    if os.getenv('STUDIO_DATASET_REFRESH') in ('YES_LOCAL_ONLY', 'oss'):
        from app.routes.studio_dataset_refresh_api import dataset_refresh_bp, refresh_enabled, health_enabled
        app.register_blueprint(dataset_refresh_bp)

    @app.before_request
    def _main_c1_native_write_fence():
        if request.method in ('GET','HEAD','OPTIONS'):
            return None
        if request.method == 'POST' and request.endpoint == 'local_saas_admin.console':
            return None
        if request.path.rstrip('/') in ('/api/auth/login','/api/auth/logout'):
            return None
        if request.endpoint in ('local_org.dispatch','local_org.native_studio') and os.getenv('CORE_LOCAL_ORGANIZATIONS') == 'YES_LOCAL_ONLY':
            return None
        if request.method=='POST' and request.endpoint=='data_notifications.notifications' and os.getenv('CORE_DATA_ALERTS') in ('YES_LOCAL_ONLY','oss'):
            return None
        if request.endpoint == 'user_appearance.update_avatar' and (
                os.getenv('CORE_USER_AVATAR_LOCAL') == 'YES_LOCAL_ONLY' or os.getenv('CORE_USER_AVATAR_ENABLED') == 'YES'):
            return None
        # The EA workspace endpoint performs its own CSRF, session and membership checks.
        if request.method == 'PUT' and request.endpoint == 'enterprise_architecture.workspace':
            return None
        if (request.endpoint == 'enterprise_architecture.presentations' and request.method in ('POST','PUT')
                and os.getenv('STUDIO_PRESENTATION_DESIGNER') in ('YES_LOCAL_ONLY','oss')):
            return None
        if request.method == 'POST' and request.endpoint in (
            'auth.forgot_password_request', 'auth.forgot_password_verify', 'auth.forgot_password_reset',
        ):
            from app.services.identity_provider import pg_reset_enabled
            try:
                if pg_reset_enabled():
                    return None
            except RuntimeError:
                return jsonify(success=False, code='IDENTITY_CONFIG_ERROR'), 503
        if request.method == 'POST' and request.endpoint in (
            'voice_auth.identify_voice', 'voice_auth.verify_archive_voice',
            'auth.voice_profile_self', 'auth.voice_enroll_self',
        ):
            from app.services.identity_provider import pg_voice_enabled
            try:
                if pg_voice_enabled():
                    return None
            except RuntimeError:
                return jsonify(success=False, code='IDENTITY_CONFIG_ERROR'), 503
        if (request.method, request.endpoint) in (
            ('PUT', 'management.save_user_groups'),
            ('PUT', 'management.save_group_menus'),
            ('POST', 'management.create_group'),
        ):
            from app.services.management_pg_read_repository import pg_management_reads_enabled

            if pg_management_reads_enabled():
                return None
        if request.method == 'PATCH' and request.endpoint == 'management.update_user_profile':
            from app.services.management_pg_write_repository import production_profile_write_enabled

            if production_profile_write_enabled():
                return None
        if request.endpoint == 'c1_studio_native_access.change_access' and os.getenv(
            'C1_STUDIO_NATIVE_ACCESS_ENABLED'
        ) == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint=='dataset_refresh.lineage' and request.method=='POST' and os.getenv('STUDIO_LINEAGE') in ('YES_LOCAL_ONLY','oss'):
            return None
        if request.endpoint in ('dataset_refresh.dataset_analyze', 'dataset_refresh.saved_analysis') and request.method == 'POST':
            from app.services.dataset_analyze import enabled as analysis_enabled
            if analysis_enabled():
                return None
        if request.endpoint == 'dataset_refresh.dataset_health' and request.method == 'POST' and health_enabled():
            return None
        if request.endpoint == 'dataset_refresh.settings' and request.method == 'POST' and refresh_enabled():
            return None
        if request.endpoint == 'historical_validation.windows' and validation.windows_enabled():
            return None
        if request.endpoint in ('historical_validation.decide','historical_validation.prepare','historical_validation.review_rows') and validation.enabled():
            return None
        if (request.method == 'POST' and request.endpoint == 'c1_studio_native_connections.preview_sql_query'
                and (os.getenv('C1_STUDIO_NATIVE_SQL_QUERY_PREVIEW') == 'YES_LOCAL_ONLY' or os.getenv('CORE_SQL_QUERY_PRODUCTION') == 'YES')):
            return None
        if (request.method == 'POST' and request.endpoint == 'c1_studio_native_connections.save_sql_query_dataset'
                and (os.getenv('C1_STUDIO_NATIVE_SQL_QUERY_SAVE') == 'YES_LOCAL_ONLY' or os.getenv('CORE_SQL_QUERY_PRODUCTION') == 'YES')):
            return None
        if (request.method == 'PUT' and request.endpoint == 'c1_studio_native_connections.stored_sql_query'
                and (os.getenv('C1_STUDIO_NATIVE_SQL_QUERY_SAVE') == 'YES_LOCAL_ONLY' or os.getenv('CORE_SQL_QUERY_PRODUCTION') == 'YES')):
            return None
        if request.endpoint in (
            'c1_studio_native_connections.test', 'c1_studio_native_connections.save',
            'c1_studio_native_connections.set_active', 'c1_studio_native_connections.change_connection_archive',
            'c1_studio_native_connections.preview_source',
            'c1_studio_native_connections.save_direct_dataset', 'c1_studio_native_connections.preview_direct_dataset',
            'c1_studio_native_connections.filter_direct_dataset',
            'c1_studio_native_connections.save_stored_dataset', 'c1_studio_native_connections.refresh_stored_dataset',
            'c1_studio_native_connections.update_dataset_settings',
            'c1_studio_native_connections.dataset_pdp_draft', 'c1_studio_native_connections.dataset_pdp_state',
        ) and os.getenv(
            'C1_STUDIO_NATIVE_CONNECTIONS_ENABLED'
        ) == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint in ('c1_pipeline_drafts.create', 'c1_pipeline_drafts.update', 'c1_pipeline_drafts.sample_preview',
                                'c1_pipeline_drafts.change_archive', 'c1_pipeline_drafts.upload_file') and os.getenv(
            'C1_STUDIO_NATIVE_PIPELINE_DRAFTS'
        ) == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint in ('c1_pipeline_drafts.submit', 'c1_pipeline_drafts.cancel') and os.getenv(
            'C1_STUDIO_NATIVE_PIPELINE_RUNTIME'
        ) == 'YES_LOCAL_ONLY':
            return None
        if request.method == 'PATCH' and request.endpoint == 'c1_native_outputs.change_archive' and os.getenv(
            'C1_STUDIO_NATIVE_PIPELINE_OUTPUTS'
        ) == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint == 'c1_native_chart_query.query' and os.getenv('C1_STUDIO_NATIVE_CHART_QUERY') == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint in ('c1_native_charts.create','c1_native_charts.update','c1_native_charts.archive') and os.getenv('C1_STUDIO_NATIVE_CHARTS') == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint in ('c1_native_schedule.save','c1_native_schedule.toggle') and os.getenv('C1_STUDIO_NATIVE_SCHEDULE_DRAFTS') == 'YES_LOCAL_ONLY':
            return None
        if request.endpoint in ('c1_native_dashboards.create','c1_native_dashboards.update','c1_native_dashboards.archive',
                                'c1_native_dashboards.change_publication','c1_native_dashboards.change_publication_share'
                                ) and os.getenv('C1_STUDIO_NATIVE_DASHBOARD_DRAFTS') == 'YES_LOCAL_ONLY':
            return None
        return jsonify(success=False, code='C1_MAIN_LOCAL_WRITE_FENCE'),423
