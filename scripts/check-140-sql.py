"""Read-only check of the reported query using the native application's existing grants."""
import re
import sys
from app.routes import c1_studio_native_connections_api as api
from app.services.studio_local_sqlserver_query import verify_local_base_tables
from app.services.studio_native_sqlserver_preview import preview
from app.services.studio_menu_access import DATASETS

def check():
    if not api.production_queries():
        raise SystemExit('Profil SQL Server native belum aktif.')
    with api.identity_connect() as db:
        db.execute('SET TRANSACTION READ ONLY')
        accounts=db.execute("SELECT user_id FROM ca_identity.user_account WHERE lower(username)='ronald' AND is_active AND NOT is_locked").fetchall()
    if len(accounts)!=1:
        raise SystemExit('Periksa akun admin internal.')
    actor=str(accounts[0][0])
    profile=api.get_user_access_profile(actor,backend=api.identity_pg)
    if not any(menu.get('route_key')==DATASETS for menu in profile['menus']):
        raise SystemExit('Akses Datasets tidak tersedia.')
    listing=api.call(actor,'LIST')
    matches=[row for row in listing.get('data',[]) if listing.get('success') is True
             and row.get('effective_role') in ('OWNER','ADMIN') and row.get('is_active')
             and (row.get('connector_type') or row.get('connection_type'))=='sqlserver'
             and row.get('database_name','').upper()=='JEC_HIS_LIVE'
             and row.get('connection_name','').upper().replace('_',' ').strip()=='ALBEDO KEDOYA']
    if len(matches)!=1:
        raise SystemExit('Koneksi aktif ALBEDO KEDOYA tidak ditemukan atau tidak unik untuk admin.')
    key=matches[0]['connection_id']
    record=api.runtime_call(actor,'SOURCE_TARGET',key)
    if record.get('success') is not True:
        raise SystemExit('Akses sumber ditolak.')
    body=api._runtime_body(record,key)
    if (body['connector_type']!='sqlserver' or body['database_name'].upper()!='JEC_HIS_LIVE'
            or (api.approved_connections().get(key) and api.approved_connections()[key]!=body['login_username'])):
        raise SystemExit('Koneksi berubah. Periksa kembali.')
    sql="""SELECT TOP (0) a.RegistrationNo
    FROM registration a LEFT JOIN PatientIdentityTracking b ON b.RegistrationNo=a.RegistrationNo
    WHERE b.RegistrationNo IS NULL AND CAST(a.RegistrationDate AS date)=CAST(GETDATE() AS date)
    AND IsVoid=0 AND IsConsul=0 AND IsTransferedToInpatient=0 AND SRRegistrationType='OPR'"""
    target=api._target(body)
    with api._source_policy():
        verify_local_base_tables(target,sql)
    result=preview(target,sql)
    if (result['rows'] or len(result['columns'])!=1 or result['has_more']
            or api.runtime_call(actor,'CHECK_SOURCE',key,record['version']).get('success') is not True):
        raise SystemExit('Periksa hasil atau versi koneksi.')
    print('PASS ALBEDO KEDOYA · JEC_HIS_LIVE · hak akses dan JOIN TOP (0), tanpa baris pasien atau penyimpanan.')

try:
    check()
except Exception as exc:
    code=str(exc) if isinstance(exc,ValueError) and re.fullmatch(r'(?:SQL|QUERY)_[A-Z_0-9]{1,64}',str(exc)) else type(exc).__name__
    print('Pemeriksaan SQL gagal',code,file=sys.stderr)
    sys.exit(1)
