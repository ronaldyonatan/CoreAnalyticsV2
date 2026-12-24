import unittest
from app.services.studio_chart_query import ChartQueryError, parse_chart_spec


class PanelContract(unittest.TestCase):
    def setUp(self):
        self.base = dict(dataset_id='local',dataset_kind='STORED',dimension='date',
                         aggregation='count',limit=250)
        line=dict(field='amount',color='#212aff',label='Revenue')
        self.calendar=dict(type='calendar_combo',bars=[dict(line,match='code',values='x,y'),
                                                      dict(line,match='',values='')],
                           line=line,divisor=1000,summary='Avg',period='2024-02',unit='K')
        group=dict(field='status',values='1',other='',colorA='#222222',colorB='#ffffff',
                   label='status',first='new',second='other',shortA='A',shortB='B')
        self.profile=dict(type='profile_mix',key='number',scope='org',unit='items',
                          breaks='25,45,66',subtitle='Profile',distribution='Years',groups=[group,group])

    def test_dynamic_tabs(self):
        auto = dict(field='branch', label='Cabang', top=5)
        custom = dict(field='channel', label='Channel', categories=[
            dict(label='Web', values='a,b', color='#123456')])
        def parse(groups):
            spec = dict(self.base, chart_type='profile_mix', panel=dict(self.profile, groups=groups))
            return parse_chart_spec(spec, allow_stored=True)['panel']['groups']
        groups = self.profile['groups'] + [auto,custom]
        self.assertEqual(parse(groups), groups)
        for invalid in [[],[auto]*7,[dict(auto, top=9)],[dict(custom, categories=custom['categories']*2)]]:
            with self.assertRaises(ChartQueryError):
                parse(invalid)

    def test_native_only(self):
        for panel in [self.calendar,self.profile]:
            spec=dict(self.base,chart_type=panel['type'],panel=panel)
            self.assertEqual(parse_chart_spec(spec,allow_stored=True)['panel'],panel)
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(dict(spec,dataset_kind='DIRECT'),allow_stored=True)
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(dict(spec,chart_type='line'),allow_stored=True)

    def test_invalid_panels(self):
        for panel in [dict(self.calendar,period='2026-13'),dict(self.calendar,divisor=0),
                      dict(self.calendar,bars=[]),dict(self.calendar,line=dict(self.calendar['line'],color='bad')),
                      dict(self.profile,breaks='1,3,2'),dict(self.profile,groups=[None,None]),
                      dict(self.profile,groups=[dict(self.profile['groups'][0],other='1')]*2)]:
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(dict(self.base,chart_type=panel['type'],panel=panel),allow_stored=True)

    def test_panel_display_properties(self):
        weekly = dict(self.base, chart_type='calendar_combo', panel=self.calendar)
        column = dict(self.base, chart_type='column')
        for base, props in [(weekly, dict(calendarGrain='week')),
                            (column, dict(columnStyle='compact', columnColor='#00bcFF')),
                            (column, dict(pie3dStyle='bars')), (column, dict(pie3dStyle='pie'))]:
            result = parse_chart_spec(dict(base, properties=props), allow_stored=True)
            self.assertEqual(result['properties'], props)
        for props in [dict(calendarGrain='iso'), dict(columnStyle='unknown'),
                      dict(columnColor='url(x)'), dict(columnColor=1), dict(pie3dStyle='unknown')]:
            with self.assertRaises(ChartQueryError):
                parse_chart_spec(dict(column, properties=props), allow_stored=True)

    def test_pie_and_donut_support_optional_metric_lists(self):
        metric=dict(aggregate='sum',field='value',label='Value',match='',values='',scope='')
        for kind in ('pie','donut'):
            base=dict(self.base,chart_type=kind)
            self.assertNotIn('panel',parse_chart_spec(base,allow_stored=True))
            panel=dict(type=kind,metrics=[metric,dict(metric,aggregate='distinct')],colors=[])
            self.assertEqual(parse_chart_spec(dict(base,panel=panel),allow_stored=True)['panel'],panel)
            for invalid in [dict(panel,metrics=[]),dict(panel,metrics=[metric]*9),
                            dict(panel,metrics=[dict(metric,aggregate='sql')]),
                            dict(panel,metrics=[dict(metric,match='code')]),
                            dict(panel,colors=[dict(label='X',color='url(bad)')])]:
                with self.assertRaises(ChartQueryError):
                    parse_chart_spec(dict(base,panel=invalid),allow_stored=True)
