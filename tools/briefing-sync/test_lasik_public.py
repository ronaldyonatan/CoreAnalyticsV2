import unittest
from datetime import datetime
from lasik_public import extract, update, SOURCES, WIB

NOW=datetime(2026,12,18,tzinfo=WIB)
NAME='RS Mata Undaan'
ROOT=SOURCES[NAME][0]
def records(text):
    return list(extract(NAME,[text],ROOT,NOW.date()))

def fake(article):
    def fetch(url):
        if url.endswith('robots.txt'):return 'User-agent: *\nDisallow: /private'
        if url==ROOT:return '<a href="/laporan-lasik">Laporan</a><a href="/private-lasik">Private</a><a href="https://other.invalid/lasik">offsite</a>'+'Info '*40
        if url==ROOT.split('/artikel')[0]+'/laporan-lasik':return '<p>'+article+'</p>'+'Keterangan '*20
        raise ValueError()
    return fetch

class PublicTest(unittest.TestCase):
    def test_scope(self):
        a,b=records('RS Mata Undaan Surabaya mencatat 1.500 pasien unik LASIK tahun 2024. RS Mata Undaan Surabaya mencatat 2.000 tindakan LASIK per mata Januari–September 2025.')
        self.assertEqual((a['count'],a['unit'],a['area'],a['end']),(1500,'patients','Surabaya','2024-12-31'))
        self.assertEqual((b['count'],b['unit'],b['end']),(2000,'eyes','2025-09-30'))
        self.assertEqual(records('RS Mata Undaan Surabaya Semester I 2025 jumlah mata LASIK: 0')[0]['count'],0)
    def test_ambiguous(self):
        for case in ['target 3','lebih dari 3','sekitar 3','3.5','-9','1,230','naik 39','10% atau 3','promo 3','sampel 3','SMILE dan 3','sejak 2020 ada 3','kumulatif 3','hingga akhir tahun 2024 ada 3','JEC 3','Makassar 3','Mei 3']:
            self.assertEqual(records('RS Mata Undaan Surabaya tahun 2025 '+case+' mata LASIK'),[],case)
        for case in ['3 pasien LASIK','3 operasi LASIK','3 tindakan LASIK dua mata','3 tindakan LASIK per mata dan SMILE']:
            self.assertFalse(records('RS Mata Undaan Surabaya tahun 2025 '+case))
        for place in ['Surabaya tahun 2026','tahun 2025','Jakarta tahun 2025']:
            self.assertFalse(records('RS Mata Undaan '+place+' 19 pasien unik LASIK'))
    def test_annual_table(self):
        html='<table><tr><th>Uraian</th><th>2024</th><th>2025</th></tr><tr><td>RS Mata Undaan Surabaya tindakan LASIK per mata</td><td>189</td><td>212</td></tr></table>'
        result=update({},NOW,fake(html))
        self.assertEqual([(r['count'],r['end']) for r in result['records']],[(189,'2024-12-31'),(212,'2025-12-31')])
        self.assertFalse(update({},NOW,fake(html.replace('2024','2024 YTD')))['records'])
    def test_sync(self):
        t='RS Mata Undaan Surabaya tahun 2025 mencatat 15 pasien unik LASIK.'
        result=update({},NOW,fake(t))
        self.assertEqual(len(result['records']),1)
        source=next(s for s in result['sources'] if s['provider']==NAME)
        self.assertEqual((source['status'],source['pages']),('checked',2))
        self.assertEqual(update(result,NOW,fake(''))['records'],[])
        self.assertEqual(update(result,NOW,lambda _: '')['records'],result['records'])
        conflict=update(result,NOW,fake(t+' '+t.replace('15','17')))
        self.assertFalse(conflict['records'])
        self.assertTrue(any(s['status']=='conflict' for s in conflict['sources']))

if __name__=='__main__':unittest.main()
