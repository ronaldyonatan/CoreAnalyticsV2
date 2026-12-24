import unittest
from app.routes.local_organization_dashboards import visible_fields


class PublishedFilterTests(unittest.TestCase):
    def test_only_published_group_fields_enable_filtering(self):
        fields = [dict(name=name,type='string') for name in ('Branch','Channel','Private')]
        source = dict(id='a',asset='visits',config={'group':'Channel'},fields=fields)
        target = dict(id='b',asset='visits',config={'group':'Branch'},fields=fields)
        unrelated = dict(id='c',asset='visits',config={'group':'Private'},fields=fields)
        cards = [dict(id=key,chart_id=key,mappings=[],drill_path=[]) for key in ('a','b')]
        doc = dict(cards=cards)
        def visible(*others):
            return visible_fields(target,doc,[target,*others])
        self.assertEqual(visible(source,unrelated), ({'Branch'}, {'Branch','Channel'}))
        self.assertEqual(visible(unrelated), ({'Branch'}, {'Branch'}))
        self.assertEqual(visible(dict(source,asset='billing')), ({'Branch'}, {'Branch','Channel'}))
        self.assertEqual(visible(dict(source,fields=[dict(name='Channel',type='int')])), ({'Branch'}, {'Branch'}))
        doc['cross_filter'] = 'dataset'
        self.assertEqual(visible(dict(source,asset='billing')), ({'Branch'}, {'Branch'}))
        doc['cross_filter'] = 'manual'
        self.assertEqual(visible(source), ({'Branch'}, {'Branch'}))
        cards[0]['mappings'] = [dict(target_card_id='b',target_column='Channel')]
        self.assertEqual(visible(source), ({'Branch'}, {'Branch','Channel'}))
