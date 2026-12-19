"""Read-only polling of the four public BEI filings."""
import calendar
import hashlib
import io
import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import re
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile

TICKERS = ("JECX", "SILO", "MIKA", "HEAL")
BASE = ("https://idx.id/Portals/0/StaticData/ListedCompanies/Corporate_Actions/"
        "New_Info_JSX/Jenis_Informasi/01_Laporan_Keuangan/02_Soft_Copy_Laporan_Keuangan/"
        "/Laporan%20Keuangan%20Tahun%20")
WIB = timezone(timedelta(hours=7))
FIRST = "2026-09-30"
INTERVAL = timedelta(hours=6)
LIMIT = 8 * 1024 * 1024
METRICS = {
    "revenue": "SalesAndRevenue", "profit": "ProfitLossAttributableToParentEntity",
    "admin": "GeneralAndAdministrativeExpenses", "gross": "GrossProfit",
    "cost": "CostOfSalesAndRevenue", "net": "ProfitLoss",
    "minority": "ProfitLossAttributableToNonControllingInterests",
}
EXTRA = {"marketing": "SellingExpenses", "finance": "InterestAndFinanceCosts",
         "cash": "NetCashFlowsReceivedFromUsedInOperatingActivities",
         "funding": "NetCashFlowsReceivedFromUsedInFinancingActivities",
         "interest": "FinanceIncome", "tax": "TaxBenefitExpenses",
         "other": "OtherIncome", "expenses": "OtherExpenses"}
BALANCE = {"assets": "Assets", "liabilities": "Liabilities", "equity": "Equity"}
SERVICES = {"bedah": "surgery", "poliklinik": "polyclinic", "lasik": "lasik",
            "rawat inap": "inpatient", "farmasi": "pharmacy", "optik": "optical",
            "administrasi pasien": "patientAdmin", "jasa honor dokter": "doctorFees",
            "lain-lain": "others"}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def url(ticker, end):
    period = {3: "TW1", 6: "TW2", 9: "TW3", 12: "Audit"}[end.month]
    return f"{BASE}{end.year}/{period}/{ticker}/instance.zip"


def periods(today, minimum):
    for year in range(today.year, int(minimum[:4])-1, -1):
        for m in (12, 9, 6, 3):
            end = date(year, m, calendar.monthrange(year, m)[1])
            if end < today and end.isoformat() >= minimum:
                yield end


def parse(blob, ticker, end):
    require(len(blob) <= LIMIT, "archive size")
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        files = [i for i in z.infolist() if i.filename == 'instance.xbrl']
        require(len(files) == 1 and files[0].file_size <= 32*1024*1024, "invalid instance")
        raw = z.read(files[0])
    require(b'\x00' not in raw and not re.search(br'<!DOCTYPE|<!ENTITY', raw, re.I), "invalid XML")
    root = ET.fromstring(raw)
    def name(e):
        return e.tag.split('}')[-1]
    require(name(root) == "xbrl", "invalid root")
    facts, contexts, labels = {}, {}, {}
    for e in root:
        tag = name(e)
        if tag == 'context':
            contexts[e.get('id')] = e
        ctx = e.get('contextRef')
        if not ctx or not e.text:
            continue
        item = (e.text.strip(), e.get('unitRef'))
        require(facts.setdefault((ctx, tag), item) == item, "conflicting duplicate")
        if tag == "ServiceOrProductName":
            labels[ctx] = item[0].lower()
    require(any(name(e) == 'unit' and e.get('id') == 'IDR' and len(e)==1 and
                name(e[0])=='measure' and e[0].text=='iso4217:IDR' for e in root), "IDR unit")
    def meta(tag):
        return facts.get(('CurrentYearInstant', tag), ('', None))[0]
    require(meta("EntityCode") == ticker, "ticker")
    require("grup" in meta("WhetherTheFinancialStatementsAreOfAnIndividualEntityOrAGroupOfEntities").lower(),
            "consolidated only")
    def money(ctx, tag):
        val, unit = facts[ctx, tag]
        require(unit == "IDR" and re.fullmatch(r'-?\d+(?:\.0+)?', val), "unit / number")
        return int(val.split('.')[0])
    def check_context(ctx, last, duration):
        node = contexts[ctx]
        dates = {name(x): x.text for x in node.iter() if name(x) in ('instant','startDate','endDate')}
        expected = {'startDate':f'{last.year}-01-01','endDate':str(last)} if duration else {'instant':str(last)}
        require(dates == expected and not any(name(x) in ('scenario','segment') for x in node.iter()), "period")
    values = {}
    for slot, ctx, instant, last in [('current','CurrentYearDuration','CurrentYearInstant',end),
                                     ('previous','PriorYearDuration','PriorEndYearInstant',end.replace(year=end.year-1))]:
        check_context(ctx,last,True)
        check_context(instant,end if slot=='current' else date(last.year,12,31),False)
        record = {k:money(ctx,tag) for k,tag in METRICS.items()}
        record.update({k:money(instant,tag) for k,tag in BALANCE.items()})
        require(record['revenue']>0 and record['admin']>=0 and record['assets']>0, 'scale')
        tolerance = 1000000 if 'Jutaan' in meta('LevelOfRoundingUsedInFinancialStatements') else 1
        for a,b in [(record['assets'], record['liabilities']+record['equity']),
                    (record['net'], record['profit']+record['minority']),
                    (record['gross'],record['revenue']-record['cost'])]:
            require(abs(a-b)<=tolerance, "totals")
        if ticker=='JECX':
            record.update({k:money(ctx,tag) for k,tag in EXTRA.items() if (ctx,tag) in facts})
            services = {}
            for ref,label in labels.items():
                if ref.startswith(ctx+'_') and label in SERVICES and (ref,'SalesAndRevenue') in facts:
                    require(SERVICES[label] not in services, 'ambiguous service')
                    services[SERVICES[label]]=money(ref,'SalesAndRevenue')
            if abs(sum(services.values())-record['revenue'])<=tolerance:
                record.update(services)
        for key,value in record.items():
            values.setdefault(key,{})[slot]=value/1e9
    return {"ticker":ticker,"end":str(end),"url":url(ticker,end),
            "audit":meta("TypeOfReportOnFinancialStatements")[:65],
            "sha256":hashlib.sha256(blob).hexdigest(),
            "values":{k:v for k,v in values.items() if len(v)==2}}


def download(link):
    import requests
    with requests.get(link,stream=True,timeout=(8,25),allow_redirects=False) as r:
        if r.status_code==404:
            return None
        require(r.status_code==200, f"HTTP {r.status_code}")
        data = bytearray()
        for chunk in r.iter_content(65536):
            data.extend(chunk)
            require(len(data)<=LIMIT,"download too large")
        return bytes(data)


def update(old,now,fetch=download):
    reports = dict(old.get('reports',{}))
    checks = {}
    for ticker in TICKERS:
        state = 'pending'
        minimum = reports.get(ticker,{}).get('end',FIRST)
        for end in periods(now.date(), minimum):
            try:
                blob = fetch(url(ticker,end))
                if blob is None:
                    continue
                report = parse(blob,ticker,end)
                if reports.get(ticker,{}).get('sha256')!=report['sha256']:
                    report['updatedAt']=now.isoformat()
                    reports[ticker]=report
                if state!='error':
                    state='current' if end==next(periods(now.date(),minimum)) else 'pending'
                break
            except Exception as ex:
                state='error'
                print(ticker, end, type(ex).__name__, str(ex)[:100], flush=True)
        checks[ticker]=state
        print(ticker,state,reports.get(ticker,{}).get('end','-'),flush=True)
    return {"schema":1,"checkedAt":now.isoformat(),"nextCheck":(now+INTERVAL).isoformat(),
            "reports":reports,"checks":checks}


def publish(path, data):
    # Same filesystem, so readers never see a partially written comparison.
    with tempfile.NamedTemporaryFile(mode='w',dir=path.parent,delete=False) as f:
        json.dump(data,f,allow_nan=False)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(f.name,0o644)
    os.replace(f.name,path)


if __name__=='__main__':
    out=Path('/out/idx.json')
    while True:
        previous=json.loads(out.read_text()) if out.exists() else {}
        snapshot=update(previous,datetime.now(WIB))
        publish(out,snapshot)
        time.sleep(max(60,(datetime.fromisoformat(snapshot['nextCheck'])-datetime.now(WIB)).total_seconds()))
