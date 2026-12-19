"""Offline scheduler tests. Synthetic records never reach the local app."""
import io
import json
import tempfile
import unittest
import zipfile
from datetime import datetime
from pathlib import Path

from sync import TICKERS, WIB, parse, periods, publish, update


def fixture(ticker, end, profit=40, admin=20):
    year = end.year
    xml = ['<xbrl><unit id="IDR"><measure>iso4217:IDR</measure></unit>',
           f'<EntityCode contextRef="CurrentYearInstant">{ticker}</EntityCode>',
           '<WhetherTheFinancialStatementsAreOfAnIndividualEntityOrAGroupOfEntities contextRef="CurrentYearInstant">Entitas grup</WhetherTheFinancialStatementsAreOfAnIndividualEntityOrAGroupOfEntities>']
    for ctx, instant, y in [('CurrentYearDuration','CurrentYearInstant',year),
                             ('PriorYearDuration','PriorEndYearInstant',year-1)]:
        last=end.replace(year=y)
        point=last if y==year else f'{y}-12-31'
        xml.append(f'<context id="{ctx}"><period><startDate>{y}-01-01</startDate><endDate>{last}</endDate></period></context>')
        xml.append(f'<context id="{instant}"><period><instant>{point}</instant></period></context>')
        for tag,num in dict(SalesAndRevenue=200,CostOfSalesAndRevenue=100,GrossProfit=100,
                            GeneralAndAdministrativeExpenses=admin,ProfitLossAttributableToParentEntity=profit,
                            ProfitLossAttributableToNonControllingInterests=10,ProfitLoss=50,
                            Assets=100,Equity=80,Liabilities=20).items():
            ref=instant if tag in ('Assets','Equity','Liabilities') else ctx
            xml.append(f'<{tag} contextRef="{ref}" unitRef="IDR">{num*1000000000}</{tag}>')
    data=io.BytesIO()
    with zipfile.ZipFile(data,'w') as z:
        z.writestr('instance.xbrl',''.join(xml)+'</xbrl>')
    return data.getvalue()


class SyncTest(unittest.TestCase):
    def test_rollover(self):
        now=datetime(2027,1,15,tzinfo=WIB)
        annual,q3=periods(now.date(),'2026-09-30')
        self.assertEqual(str(annual),'2026-12-31')
        def first(link):
            ticker=link.split('/')[-2]
            if '/Audit/' in link:
                return fixture(ticker,annual) if ticker=='JECX' else None
            return fixture(ticker,q3)
        data=update({},now,first)
        self.assertEqual(data['checks']['SILO'],'pending')
        self.assertEqual(data['reports']['JECX']['end'],str(annual))
        self.assertEqual(data['reports']['SILO']['end'],str(q3))
        def failed(link):
            if 'JECX' in link:
                return b'incomplete download'
            raise TimeoutError()
        backup=update(data,now,failed)
        self.assertEqual(data['reports'],backup['reports'])
        self.assertEqual(set(backup['checks'].values()),{'error'})
        latest=update(backup,now,lambda link:fixture(link.split('/')[-2],annual))
        self.assertEqual(set(latest['checks'].values()),{'current'})
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'idx.json'
            publish(path,data)
            publish(path,latest)
            self.assertEqual(json.loads(path.read_text()),latest)

    def test_correction(self):
        now=datetime(2026,12,18,tzinfo=WIB)
        end=next(periods(now.date(),'2026-09-30'))
        first=update({},now,lambda link:fixture(link.split('/')[-2],end))
        revised=update(first,now,lambda link:fixture(link.split('/')[-2],end,admin=21))
        self.assertNotEqual(first['reports']['JECX']['sha256'],revised['reports']['JECX']['sha256'])
        self.assertEqual(revised['reports']['JECX']['values']['admin']['current'],21)
        self.assertEqual(first['reports']['JECX']['values']['admin']['current'],20)

    def test_wrong_ticker_period_or_total(self):
        now=datetime(2027,5,1,tzinfo=WIB)
        current,old,*_=periods(now.date(),'2026-09-30')
        for blob in [fixture('SILO',current),fixture('JECX',old),fixture('JECX',current,99)]:
            with self.assertRaises(ValueError):
                parse(blob,'JECX',current)

if __name__=='__main__':
    unittest.main()
