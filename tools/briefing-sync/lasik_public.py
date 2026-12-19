"""Public Indonesian LASIK volumes. No user data, credentials or database access."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

from sync import WIB, publish

# A site with multiple locations must explicitly identify its city or network.
SOURCES = {
    'JEC': ('https://jec.co.id/id', r'\bJEC\b', ('Jakarta','Semarang','Surabaya','Makassar')),
    'Ciputra SMG': ('https://ciputrasmgeyeclinic.com/', r'\bCiputra SMG\b', ('Jakarta','Surabaya')),
    'KMN EyeCare': ('https://www.klinikmatanusantara.com/id/', r'\b(?:KMN EyeCare|Klinik Mata Nusantara)\b', ('Jakarta',)),
    'SILC Lasik Center': ('https://silclasikcenter.com/artikel/semua_artikel', r'\bSILC\b', ('Jakarta',)),
    'EyeQu': ('https://www.eyequ.com/artikel', r'\bEyeQu\b', ('Jakarta','Makassar')),
    'RSI Sultan Agung': ('https://www.rsisultanagung.co.id/', r'\b(?:RSI|RS Islam|Rumah Sakit Islam) Sultan Agung\b', ('Semarang',)),
    'RS Mata Undaan': ('https://rsmataundaan.co.id/artikel/', r'\b(?:RSMU|(?:RS|Rumah Sakit) Mata Undaan)\b', ('Surabaya',)),
    'National Eye Center': ('https://nationaleyecenter.id/blog/', r'\b(?:National Eye Center|NEC)\b', ('Surabaya',)),
}
AGENT = 'CoreAnalyticsBriefing'
INTERVAL = timedelta(hours=12)
LIMIT = 2*1024*1024
CITY = re.compile(r'\b(Jakarta|Surabaya|Semarang|Makassar|Kendari|Kediri|Bali|Bandung|Medan|Banjarbaru|Bekasi|Tangerang)\b',re.I)
NETWORK = re.compile(r'\b(?:seluruh (?:jaringan|cabang|fasilitas)|secara nasional|se[- ]indonesia|grup jec|jec group)\b',re.I)
EXCLUDE = re.compile(r'\b(?:smile|silk|prk|icl|lvc|presbyond|skrining|konsultasi|pra|pre|kumulatif|sejak|hingga|sampai saat ini|lebih dari|hampir|sekitar|sedikitnya|minimal|termasuk|sampel|studi|penelitian|target|diperkirakan|promo|gratis|proyeksi|rata.rata|bertambah|peningkatan|penurunan|berkurang|turun|naik|dari|meningkat|dua mata|per pasien|paket|hasil|per tahun|rencana|akan|diharapkan|sekitar|setidaknya|kurang|di atas|melampaui|mendekati|belum|tidak|minus|potensi|estimasi|ribu|juta|per bulan|per hari)\b|[%±+<>]',re.I)
COUNT = r'(?<![\w.,-])([1-9]\d{0,2}(?:\.\d{3})+|[1-9]\d{0,7}|0)(?!\d|[.,]\d)'
UNITS = {
    'patients': r'(?:pasien unik (?:yang (?:menjalani|menerima) )?(?:(?:operasi|tindakan) )?lasik|pasien lasik unik)',
    'eyes': r'(?:mata (?:yang )?(?:menjalani |dioperasi (?:dengan )?)?(?:(?:operasi|tindakan) )?lasik|(?:operasi|tindakan) lasik \(?(?:dihitung )?per mata\)?)',
}
PERIOD = re.compile(r'\b(?:(januari\s*(?:-|–|sampai|hingga)\s*(maret|juni|september|desember)|semester (?:i|1|pertama)|sepanjang|selama|tahun)\s+(?:tahun )?)(20\d\d)\b',re.I)
MONTHS = {'maret':'03-31','juni':'06-30','september':'09-30','desember':'12-31'}

class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.blocks, self.parts = [], [], []
        self.hidden = 0
    def flush(self):
        text=' '.join(''.join(self.parts).split())
        if text: self.blocks.append(text)
        self.parts=[]
    def handle_starttag(self,tag,attrs):
        if tag in ('script','style','noscript','svg'): self.hidden+=1
        if self.hidden: return
        if tag=='a': self.links.append(dict(attrs).get('href') or '')
        if tag in ('p','li','article','div','br','tr','h1','h2','h3'): self.flush()
        if tag=='table': self.blocks.append('')
        if tag in ('td','th'): self.parts.append(' | ')
    def handle_endtag(self,tag):
        if tag in ('script','style','noscript','svg'): self.hidden=max(0,self.hidden-1)
        if tag in ('p','li','article','div','tr','h1','h2','h3'): self.flush()
    def handle_data(self,data):
        if not self.hidden:self.parts.append(data)
    def close(self):
        super().close()
        self.flush()

def volume_lines(blocks):
    # A two-year table is admissible only when the row itself names the provider,
    # unit and coverage. Do not borrow a nearby heading for an unrelated figure.
    header=None
    for block in blocks:
        cells=[cell.strip() for cell in block.lstrip(' |').split('|')]
        if len(cells)==3 and re.fullmatch(r'indikator|uraian|keterangan|layanan',cells[0],re.I) and all(
                re.fullmatch(r'(?:tahun )?20\d\d',c,re.I) for c in cells[1:]):
            header=[c[-4:] for c in cells[1:]]
        elif header and len(cells)==3 and all(re.fullmatch(COUNT,c) for c in cells[1:]):
            for year,number in zip(header,cells[1:]):
                yield f'{cells[0]}: {number} tahun {year}'
        else:
            header=None
            yield block

def extract(provider,blocks,url,today):
    _,brand,cities=SOURCES[provider]
    for block in volume_lines(blocks):
        for s in re.split(r'\.\s+|[!?;]',block):
            if not 20<=len(s)<=500 or 'lasik' not in s.lower() or not re.search(brand,s,re.I):continue
            if any(other!=provider and re.search(item[1],s,re.I) for other,item in SOURCES.items()):continue
            places={c.title() for c in CITY.findall(s)}
            if NETWORK.search(s) and not places: area='network'
            elif len(places)==1 and places.issubset(cities) and not NETWORK.search(s):area=next(iter(places))
            else:continue
            if provider=='Ciputra SMG' and area=='Jakarta' and not re.search(r'\b(seluruh|semua|kedua) (?:lokasi|unit|klinik|cabang)\b',s,re.I):continue
            if provider=='JEC' and area!='network' and not re.search(r'\b(seluruh|semua) (?:lokasi|unit)\b',s,re.I):continue
            dates=list(PERIOD.finditer(s))
            if re.search(r'\b(?:awal|akhir|sampai|sejak|pertengahan|periode berjalan|hingga|per) tahun\b',s,re.I):continue
            if len(dates)!=1 or len(re.findall(r'\b20\d\d\b',s))!=1:continue
            match=dates[0]
            span,month,year=match.groups()
            end=year+'-'+MONTHS.get((month or '').lower(),'06-30' if span.lower().startswith('semester') else '12-31')
            if end>=str(today) or year<'2023':continue
            body=s[:match.start()]+' '+s[match.end():]
            if EXCLUDE.search(body) or re.search(r'\b(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|kuartal|triwulan|semester)\b',body,re.I):continue
            if len(re.findall(r'\d+(?:[.,]\d+)*',body))!=1:continue
            if re.search(r'\bpasien\b',body,re.I) and re.search(r'\bmata (?:yang |lasik)|per mata',body,re.I):continue
            for unit,pattern in UNITS.items():
                result=re.search(COUNT+r'\s+'+pattern+r'(?!\w)',body,re.I) or re.search(
                    pattern+r'\s*(?:\||:|sebanyak|mencapai|berjumlah|tercatat sebanyak)\s*'+COUNT+r'(?![\w,])',body,re.I)
                if result:
                    yield dict(provider=provider,area=area,unit=unit,end=end,count=int(result[1].replace('.','')),url=url)

def read(url):
    import requests
    with requests.get(url,headers={'User-Agent':AGENT},timeout=(4,9),stream=True,allow_redirects=False) as response:
        if response.status_code==404 and url.endswith('/robots.txt'):return ''
        if response.status_code!=200:raise ValueError('HTTP')
        body=bytearray()
        for chunk in response.iter_content(32768):
            body.extend(chunk)
            if len(body)>LIMIT:raise ValueError('size')
        return body.decode('utf-8','replace')

def links(root,page):
    urls={}
    for link in page.links:
        try:
            target=urlsplit(urljoin(root,link))
            if target.scheme!='https' or target.netloc!=urlsplit(root).netloc or target.query:continue
            path=target.path.lower()
            if not re.fullmatch(r'/[a-z0-9_/-]{2,200}',path) or path==urlsplit(root).path.lower():continue
            if re.search('testimonial|testimoni|promo|quiz|login|kategori|category|booking|daftar|reservasi|kontak',path):continue
            if not re.search('laporan|kinerja|statistik|tahunan|lasik|volume|capaian|pertumbuhan|pencapaian|milestone',path):continue
            urls[target._replace(fragment='').geturl()]=int(bool(re.search('laporan|kinerja|statistik|tahunan|capaian|pertumbuhan|milestone',path)))
        except ValueError: continue
    return sorted(urls,key=urls.get,reverse=True)[:4]

def scan(provider,today,fetch=read):
    root=SOURCES[provider][0]
    result=dict(provider=provider,url=root,pages=0,status='error',records=[],visited=[])
    try:
        rules=RobotFileParser()
        rules.parse(fetch(urljoin(root,'/robots.txt')).splitlines())
        def page(url):
            if not rules.can_fetch(AGENT,url):raise ValueError('robots')
            p=Page()
            p.feed(fetch(url))
            p.close()
            if len(' '.join(p.blocks))<120 and not any('lasik' in b.lower() for b in p.blocks):raise ValueError('unreadable')
            result['visited'].append(url)
            result['pages']+=1
            result['records'].extend(extract(provider,p.blocks,url,today))
            return p
        home=page(root)
        result['status']='checked'
        for url in links(root,home):
            try:
                if not rules.can_fetch(AGENT,url):continue
                if fetch is read:time.sleep(max(1,rules.crawl_delay(AGENT) or 1))
                page(url)
            except Exception:
                result['status']='partial'
    except Exception:
        result['status']='error'
    return result

def update(previous,now,fetch=read):
    with ThreadPoolExecutor(max_workers=4) as executor:
        sources=list(executor.map(lambda name:scan(name,now.date(),fetch),SOURCES))
    rows={}
    visited=set()
    for item in sources:
        visited.update(item.pop('visited'))
        for r in item.pop('records'):
            key=(r['provider'],r['area'],r['unit'],r['end'])
            rows.setdefault(key,{})[r['count']]=r
    # Retain verified historical observations when an article rolls off the news index.
    records={}
    for old in previous.get('records',[]):
        if old.get('provider') not in SOURCES or old.get('url') in visited:continue
        key=tuple(old[k] for k in ('provider','area','unit','end'))
        if old['end']>=str(now.year-4):records[key]=old
    for key,values in rows.items():
        if len(values)!=1:
            records.pop(key,None)
            next(s for s in sources if s['provider']==key[0])['status']='conflict'
        else:
            records[key]={**next(iter(values.values())),'verifiedAt':now.isoformat()}
    return dict(schema=1,checkedAt=now.isoformat(),nextCheck=(now+INTERVAL).isoformat(),
                sources=sources,records=list(records.values()))

if __name__=='__main__':
    out=Path('/out/lasik.json')
    while True:
        try:
            previous=json.loads(out.read_text()) if out.exists() else {}
            snapshot=update(previous,datetime.now(WIB))
            publish(out,snapshot)
            for source in snapshot['sources']:
                print(source['provider'],source['status'],source['pages'],flush=True)
            print('LASIK observations',len(snapshot['records']),flush=True)
            time.sleep(INTERVAL.total_seconds())
        except Exception as exc:
            print('LASIK sync failed',type(exc).__name__,flush=True)
            time.sleep(900)
