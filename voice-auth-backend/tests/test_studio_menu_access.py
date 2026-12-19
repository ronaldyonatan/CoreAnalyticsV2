"""Contract of the menu layer, before existing Studio object permissions."""
import os
import unittest
from unittest.mock import patch

from flask import Flask

from app.services.studio_menu_access import allowed_menus, studio_request_allowed
from app.studio_native_runtime import register_native_studio


class StudioMenuAccessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = Flask(__name__)
        with patch.dict(os.environ, STUDIO_DATASET_REFRESH='YES_LOCAL_ONLY'):
            register_native_studio(cls.app)

    def test_all_native_endpoints_have_menu_rules(self):
        for rule in self.app.url_map.iter_rules():
            if not rule.rule.startswith('/api/studio/'):
                continue
            blueprint, endpoint = rule.endpoint.split('.')
            for method in rule.methods - {'OPTIONS', 'HEAD'}:
                with self.subTest(endpoint=rule.endpoint, method=method):
                    self.assertTrue(allowed_menus(blueprint, endpoint, method, 'DATASET'))

    def test_grants_are_not_interchangeable(self):
        for method, path, grant in [
            ('POST', 'native-connections/test', 'data_studio'),
            ('GET', 'native-connections/stored-jobs', 'studio_datasets'),
            ('POST', 'native-pipeline-drafts', 'studio_pipelines'),
            ('GET', 'historical-validation/overview', 'studio_forensics'),
            ('POST', 'native-charts', 'studio_charts'),
            ('POST', 'native-designer/dashboards', 'studio_designer'),
            ('POST', 'native-scheduler', 'studio_scheduler'),
            ('GET', 'native-designer/dashboards/folder', 'dashboards'),
            ('POST', 'native-preview/access/CHART/00000000-0000-0000-0000-000000000001', 'studio_charts'),
        ]:
            with self.subTest(path=path), self.app.test_request_context('/api/studio/'+path, method=method):
                self.assertTrue(studio_request_allowed([{'route_key':grant}]))
                self.assertFalse(studio_request_allowed([]))
                self.assertFalse(studio_request_allowed([{'route_key':'dashboard_designer'}]))
                if grant != 'data_studio':
                    self.assertFalse(studio_request_allowed([{'route_key':'data_studio'}]))
                if grant != 'dashboards':
                    self.assertFalse(studio_request_allowed([{'route_key':'dashboards'}]))

    def test_viewer_can_render_but_not_manage_charts(self):
        viewer = [{'route_key':'dashboards'}]
        path = '/api/studio/native-charts/00000000-0000-0000-0000-000000000001'
        with self.app.test_request_context(path):
            self.assertTrue(studio_request_allowed(viewer))
        with self.app.test_request_context(path, method='PUT'):
            self.assertFalse(studio_request_allowed(viewer))
