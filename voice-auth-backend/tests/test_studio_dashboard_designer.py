import copy
import json
import unittest
from unittest.mock import patch
from flask import Flask

from app.routes import studio_dashboard_designer_api as routes
from app.services import studio_dashboard_designer as service

USER = '11111111-1111-4111-8111-111111111111'
CARD = '22222222-2222-4222-8222-222222222222'
CHART = '33333333-3333-4333-8333-333333333333'
DOCUMENT = {'version':1, 'style':{'background':'#081522','cardBackground':'#102333','textColor':'#eefaff'},
 'cards':[{'id':CARD,'chart_id':CHART,'title':'Revenue','background':'#102333',
           'x':0,'y':0,'w':6,'h':4,'mappings':[],'drill_path':[]}]}
PAGE = '44444444-4444-4444-8444-444444444444'
FRAME = '55555555-5555-4555-8555-555555555555'
BLOCK = '66666666-6666-4666-8666-666666666666'
DOCUMENT_V2 = {'version':2,'pages':[{'id':PAGE,'name':'Overview'}],
 'style':{'background':'#081522','textColor':'#eefaff'},
 'cards':[{'id':CARD,'page_id':PAGE,'chart_id':CHART,'title':'Revenue','background':'#102333','x':0,'y':0,'w':6,'h':4,'mappings':[],'drill_path':[]}],
 'frames':[{'id':FRAME,'page_id':PAGE,'x':6,'y':0,'w':6,'h':4}],
 'blocks':[{'id':BLOCK,'page_id':PAGE,'x':0,'y':4,'w':12,'h':3,'kind':'text','text':'Judul','image':'','alt':'','color':'#ffffff','font_size':24,'align':'left'}]}


class DashboardTests(unittest.TestCase):
    def test_exploration(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        level = dict(name='Branch', title='Revenue', unit='raw', kind='column', agg='sum', measure='Amount')
        path = dict(levels=[level], fields=['Date','Branch'])
        doc['cards'][0]['exploration'] = path
        self.assertEqual(service.validate_document(doc), doc)
        for invalid in [dict(fields=['Date']*2),dict(levels=[level]*9),dict(levels=[dict(level,kind='bogus')])]:
            doc['cards'][0]['exploration'] = dict(path, **invalid)
            with self.assertRaises(service.DashboardError):
                service.validate_document(doc)

    def test_optional_automatic_cross_filter(self):
        for option in ['auto','manual','dataset']:
            doc = dict(DOCUMENT_V2, cross_filter=option)
            self.assertEqual(service.validate_document(doc), doc)
        with self.assertRaises(service.DashboardError):
            service.validate_document(dict(DOCUMENT_V2, cross_filter='unknown'))

    def test_profile_filters_only_for_native_aggregate_requests(self):
        from app.services.studio_chart_query import parse_chart_spec, ChartQueryError
        for op, value in [('profile_in','true,1'), ('profile_rest','True,1'), ('profile_band','2:25,45,66')]:
            spec = dict(dataset_kind='STORED',dataset_id=CHART,dimension='',aggregation='count',chart_type='kpi',
                        filters=[dict(column='field', operator=op, value=value)])
            self.assertEqual(parse_chart_spec(spec,allow_stored=True,dashboard_points=True)['filters'], spec['filters'])
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(spec, allow_stored=True)
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(dict(spec,dataset_kind='DIRECT'),allow_stored=True,dashboard_points=True)

    def test_company_reports_are_local_panel_references_not_query_definitions(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        panel = doc['cards'].pop()
        del panel['chart_id']
        panel['report'] = 'quarterly'
        source = dict(panel, id=USER, title='Healthcare', report='healthcare', y=8,
                      mappings=[{'target_card_id':CARD, 'target_column':'HealthcareID'}])
        doc['company_panels'] = [source, panel]
        doc['presentation'] = [dict(page_id=PAGE, voice=True, layout=True, fade=True,
            compare_id=USER, sync_period=True, direction='columns',
            charts=[dict(card_id=CARD, enabled=True, alias='Pendapatan')])]
        self.assertEqual(service.validate_document(copy.deepcopy(doc)), doc)
        for change in [dict(report='unknown'), dict(chart_id=CHART), dict(id=USER),
                       dict(endpoint='untrusted'), dict(drill_path=['Amount']), dict(page_id=FRAME)]:
            with self.subTest(change=change), self.assertRaises(service.DashboardError):
                service.validate_document(dict(doc, company_panels=[source,dict(panel,**change)]))
        with self.assertRaises(service.DashboardError):
            service.validate_document(dict(doc,cards=[panel],company_panels=[source]))

    def test_presentation_is_optional_and_scoped_to_its_page(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        self.assertNotIn('presentation', service.validate_document(doc))
        source = dict(doc['cards'][0], id=USER, title='Cabang', y=8,
                      mappings=[{'target_card_id':CARD, 'target_column':'Branch'}])
        doc['cards'].append(source)
        doc['global_filters'] = []
        page = dict(page_id=PAGE, voice=True, layout=True, fade=False, compare_id=USER,
                    sync_period=True, direction='columns',
                    charts=[dict(card_id=CARD, enabled=True, alias='Pendapatan')])
        doc['presentation'] = [page]
        self.assertEqual(service.validate_document(json.loads(json.dumps(doc))), doc)
        for change in [dict(voice='true'), dict(direction='bad'), dict(compare_id=CARD),
                       dict(compare_id=FRAME), dict(page_id=BLOCK), dict(transcript='private'),
                       dict(charts=page['charts'] * 2),
                       dict(charts=[dict(page['charts'][0], alias='a' * 81)]),
                       dict(charts=[dict(page['charts'][0], card_id=BLOCK)])]:
            with self.subTest(change=change), self.assertRaises(service.DashboardError):
                service.validate_document(dict(doc, presentation=[dict(page, **change)]))
        doc['pages'].append({'id':CHART,'name':'Second'})
        source['page_id']=CHART
        with self.assertRaises(service.DashboardError):
            service.validate_document(doc)

    def test_card_background_mode_preserves_existing_documents(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        self.assertNotIn('background_mode', service.validate_document(doc)['cards'][0])
        for mode in ('theme', 'custom'):
            doc['cards'][0]['background_mode'] = mode
            self.assertEqual(service.validate_document(doc)['cards'][0]['background_mode'], mode)
        doc['cards'][0]['background_mode'] = 'invalid'
        with self.assertRaises(service.DashboardError):
            service.validate_document(doc)

    def test_theme_background_round_trip_and_invalid_color(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        doc['style']['background'] = 'theme'
        self.assertEqual(service.validate_document(doc)['style']['background'], 'theme')
        doc['style']['background'] = 'url(https://example.com)'
        with self.assertRaises(service.DashboardError):
            service.validate_document(doc)

    def test_html_slot_bindings_and_filter_controls(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        block = doc['blocks'][0]
        block.update(kind='html', text='<header><div data-slot="period"></div></header>', slots={'period':CARD})
        for mode in ('month','year','healthcare'):
            doc['cards'][0]['control'] = mode
            self.assertEqual(service.validate_document(doc), doc)
        for invalid in ({'slots':{'period':FRAME}}, {'slots':{'missing':CARD}},
                        {'text':block['text']*2}, {'text':block['text']+'<script>run()</script>'},
                        {'text':'<div data-slot="period" onclick="run()"></div>'}):
            broken = copy.deepcopy(doc)
            broken['blocks'][0].update(invalid)
            with self.assertRaises(service.DashboardError):
                service.validate_document(broken)
        doc['cards'][0]['control']='other'
        with self.assertRaises(service.DashboardError):
            service.validate_document(doc)

    def test_dashboard_components_bind_cards_on_the_same_page_once(self):
        doc = copy.deepcopy(DOCUMENT_V2)
        block = doc['blocks'][0]
        block.update(kind='daily-header', sources=[CARD])
        self.assertEqual(service.validate_document(doc), doc)
        block.update(kind='daily-kpis', metrics=['LASER','ADM'])
        self.assertEqual(service.validate_document(doc), doc)
        for invalid in ({'metrics':[]}, {'metrics':['ADM','ADM']}, {'metrics':['OTHER']},
                        {'sources':[CARD,CARD]}, {'sources':[FRAME]}, {'sources':'invalid'}):
            broken = copy.deepcopy(doc)
            broken['blocks'][0].update(invalid)
            with self.assertRaises(service.DashboardError):
                service.validate_document(broken)
        doc['pages'].append({'id':USER,'name':'Other'})
        block['page_id'] = USER
        with self.assertRaises(service.DashboardError):
            service.validate_document(doc)

    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(routes.studio_dashboard_designer_bp)
        self.client = app.test_client()

    def test_document_validation_rejects_unknown_fields_and_invalid_interactions(self):
        self.assertEqual(service.validate_document(copy.deepcopy(DOCUMENT))['version'], 1)
        broken = copy.deepcopy(DOCUMENT)
        broken['cards'][0]['mappings'] = [{'target_card_id':CARD,'target_column':'secret'}]
        with self.assertRaises(service.DashboardError): service.validate_document(broken)

    def test_v2_validates_pages_content_and_references(self):
        self.assertEqual(service.validate_document(copy.deepcopy(DOCUMENT_V2))['version'], 2)
        broken=copy.deepcopy(DOCUMENT_V2); broken['frames'][0]['page_id']=USER
        with self.assertRaises(service.DashboardError): service.validate_document(broken)
        broken=copy.deepcopy(DOCUMENT_V2); broken['blocks'][0]['id']=CARD
        with self.assertRaises(service.DashboardError): service.validate_document(broken)
        broken=copy.deepcopy(DOCUMENT_V2); broken['cards'][0]['mappings']=[{'target_card_id':FRAME,'target_column':'x'}]
        with self.assertRaises(service.DashboardError): service.validate_document(broken)
        broken=copy.deepcopy(DOCUMENT_V2); broken['blocks'][0]['kind']='image'; broken['blocks'][0]['image']='data:image/png;base64,PHN2Zz4='
        with self.assertRaises(service.DashboardError): service.validate_document(broken)

    def test_v2_cosmic_style_is_optional_and_validated(self):
        cosmic=copy.deepcopy(DOCUMENT_V2); cosmic['style']['appearance']='cosmic'
        self.assertEqual(service.validate_document(cosmic)['style']['appearance'], 'cosmic')
        cosmic['style']['appearance']='unexpected'
        with self.assertRaises(service.DashboardError): service.validate_document(cosmic)

    def test_v2_save_checks_chart_and_source_access(self):
        from app.routes import studio_charts_api
        chart={'config':{'dataset_id':CARD,'dataset_kind':'DIRECT'}}
        with patch.object(service,'get_chart',return_value=chart), patch.object(studio_charts_api,'authorized_dataset') as authorize, patch.object(service,'_call',return_value={'success':True}) as call:
            service.save_dashboard(USER,'Test',copy.deepcopy(DOCUMENT_V2))
        authorize.assert_called_once_with(USER,CARD,'DIRECT')
        self.assertEqual(call.call_args.kwargs['ExpectedVersion'],0)
        broken = copy.deepcopy(DOCUMENT)
        broken['cards'][0]['query'] = 'untrusted'
        with self.assertRaises(service.DashboardError): service.validate_document(broken)

    def test_create_uses_client_id_for_retry(self):
        with patch.object(routes, '_principal', return_value=USER), patch.object(routes, '_mutating'), patch.object(routes, 'save_dashboard', return_value={'dashboard_id':CARD,'version':1}) as save:
            response=self.client.post('/api/studio/designer/dashboards', json={'name':'Test','document':DOCUMENT_V2,'dashboard_id':CARD})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(save.call_args.args[3], CARD)

    def test_save_and_reopen_preserves_pages_layout_and_content(self):
        from app.routes import studio_charts_api
        chart={'config':{'dataset_id':CARD,'dataset_kind':'DIRECT'}}
        stored={}
        def gateway(actor, action, **fields):
            self.assertEqual(actor, USER)
            if action == 'SAVE':
                stored.update(fields)
                return {'success':True,'dashboard_id':CARD,'version':1}
            if action == 'GET':
                return {'success':True,'dashboard_id':CARD,'dashboard_name':stored['Name'],'version':1,'document_json':stored['Document']}
            raise AssertionError(action)
        with patch.object(routes,'_principal',return_value=USER), patch.object(routes,'_viewer_principal',return_value=USER), patch.object(routes,'_mutating'), patch.object(service,'get_chart',return_value=chart), patch.object(studio_charts_api,'authorized_dataset'), patch.object(service,'_call',side_effect=gateway):
            created=self.client.post('/api/studio/designer/dashboards',json={'name':'Test','document':DOCUMENT_V2,'dashboard_id':CARD})
            reopened=self.client.get(f'/api/studio/designer/dashboards/{CARD}')
        self.assertEqual(created.status_code,200)
        self.assertEqual(reopened.status_code,200)
        self.assertEqual(reopened.json['data']['document'],DOCUMENT_V2)
        self.assertEqual(json.loads(stored['Document']),DOCUMENT_V2)

    def test_viewer_requires_session_and_dashboard_access(self):
        with patch.object(routes, '_viewer_principal', side_effect=PermissionError('AUTH_REQUIRED')):
            response = self.client.get(f'/api/studio/designer/dashboards/{CARD}')
        self.assertEqual(response.status_code, 401)
        with patch.object(routes, '_viewer_principal', return_value=USER), patch.object(routes, 'get_dashboard', side_effect=service.DashboardError('DASHBOARD_NOT_FOUND', 404)):
            response = self.client.get(f'/api/studio/designer/dashboards/{CARD}/charts/{CHART}')
        self.assertEqual(response.status_code, 404)

    def test_viewer_cannot_use_chart_outside_dashboard_or_change_dataset(self):
        from app.routes import studio_charts_api
        chart={'config': {'dataset_id': CARD, 'dataset_kind':'DIRECT'}}
        with patch.object(routes, '_viewer_principal', return_value=USER), patch.object(routes, '_mutating'), patch.object(routes, 'get_dashboard', return_value={'document':DOCUMENT_V2}), patch('app.services.studio_charts.get_chart', return_value=chart), patch.object(studio_charts_api, 'query') as query:
            outside = self.client.get(f'/api/studio/designer/dashboards/{CARD}/charts/{FRAME}')
            wrong_source = self.client.post(f'/api/studio/designer/dashboards/{CARD}/charts/{CHART}/query', json={'dataset_id':USER,'dataset_kind':'DIRECT'})
        self.assertEqual(outside.status_code,404)
        self.assertEqual(wrong_source.status_code,404)
        query.assert_not_called()

    def test_viewer_query_requires_csrf_and_delegates_source_checks(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        from flask import jsonify
        chart={'config': {'dataset_id': CARD, 'dataset_kind':'DIRECT'}}
        handler=Mock(side_effect=lambda actor: jsonify(success=True, data={'rows':[]}))
        path=f'/api/studio/designer/dashboards/{CARD}/charts/{CHART}/query'
        with patch.object(routes, '_viewer_principal', return_value=USER), patch.object(routes, 'get_dashboard', return_value={'document':DOCUMENT_V2}), patch('app.services.studio_charts.get_chart', return_value=chart), patch('app.routes.studio_charts_api.query', SimpleNamespace(__wrapped__=handler)):
            with patch.object(routes, '_mutating', side_effect=PermissionError('CSRF_ORIGIN_REJECTED')):
                denied=self.client.post(path,json={'dataset_id':CARD,'dataset_kind':'DIRECT'})
            self.assertEqual(denied.status_code,403)
            handler.assert_not_called()
            with patch.object(routes, '_mutating'):
                allowed=self.client.post(path,json={'dataset_id':CARD,'dataset_kind':'DIRECT'})
            self.assertEqual(allowed.status_code,200)
            handler.assert_called_once_with(USER)

    def test_large_payload_is_rejected_before_json_parsing(self):
        with patch.object(routes, '_principal', return_value=USER), patch.object(routes, '_mutating'), patch.object(routes, 'save_dashboard') as save:
            response=self.client.post('/api/studio/designer/dashboards', data=b' '*8_000_001, content_type='application/json')
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.json['code'], 'DASHBOARD_DOCUMENT_TOO_LARGE')
        save.assert_not_called()

    def test_mutating_routes_require_csrf_before_storage(self):
        with patch.object(routes, '_principal', return_value=USER), patch.object(routes, '_mutating', side_effect=PermissionError('CSRF_ORIGIN_REJECTED')), patch.object(routes, 'save_dashboard') as save:
            response = self.client.post('/api/studio/designer/dashboards', json={'name':'x','document':DOCUMENT})
        self.assertEqual(response.status_code, 403)
        save.assert_not_called()

    def test_save_checks_chart_and_source_access(self):
        from app.routes import studio_charts_api
        chart={'config':{'dataset_id':CARD,'dataset_kind':'DIRECT'}}
        with patch.object(service, 'get_chart', return_value=chart) as get, patch.object(studio_charts_api, 'authorized_dataset') as authorize, patch.object(service, '_call', return_value={'success':True}):
            service.save_dashboard(USER, 'Test', copy.deepcopy(DOCUMENT))
        get.assert_called_once_with(USER, CHART)
        authorize.assert_called_once_with(USER, CARD, 'DIRECT')

    def test_invalid_or_inaccessible_dashboard_does_not_write(self):
        broken=copy.deepcopy(DOCUMENT)
        broken['cards'][0]['w']=99
        with patch.object(service, '_call') as call, self.assertRaises(service.DashboardError):
            service.save_dashboard(USER, 'Test', broken)
        call.assert_not_called()

    def test_inaccessible_chart_cannot_be_saved(self):
        from app.services.studio_charts import ChartError
        with patch.object(routes, '_principal', return_value=USER), patch.object(routes, '_mutating'), \
             patch.object(service, 'get_chart', side_effect=ChartError('CHART_NOT_FOUND', 404)), \
             patch.object(service, '_call') as call:
            response = self.client.post('/api/studio/designer/dashboards', json={'name':'Test','document':DOCUMENT})
        self.assertEqual(response.status_code, 404)
        call.assert_not_called()

    def test_version_conflict_is_returned_to_editor(self):
        with patch.object(routes, '_principal', return_value=USER), patch.object(routes, '_mutating'), \
             patch.object(routes, 'save_dashboard', side_effect=service.DashboardError('DASHBOARD_VERSION_CONFLICT', 409)):
            response = self.client.put(f'/api/studio/designer/dashboards/{CARD}', json={'name':'Test','document':DOCUMENT,'expected_version':1})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json['code'], 'DASHBOARD_VERSION_CONFLICT')


if __name__ == '__main__': unittest.main()
