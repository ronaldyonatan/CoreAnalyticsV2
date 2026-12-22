import { ImpactDialog } from './LineageImpact';
import { lineageEnabled } from './lineageLoader';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { ConnectionForm, ConnectionPreview, Icon } from './ConnectionForm';
import { connectorLabels, connectorPort, empty, enterprisePreviews, nativeTrial, pendingConnectors, universalPreviews, type Form } from './connectionFormData';
import ConnectionUniverse, { connectionGroup, connectionGroups, sourceLabels } from './ConnectionUniverse';
import OwnershipGrid from './OwnershipGrid';
import './ownership-all-modules.css';
import './connection-catalog-refinement.css';
import './connection-catalog-grid.css';
import './connection-inspector-deck.css';
import OwnershipPicker from './OwnershipPicker';
import NativeObjectSharing from './NativeObjectSharing';
import ArchiveConfirmation from './ArchiveConfirmation';
import { UniverseHeader, UniverseToolbar, UniverseCatalogHeader, UniverseCatalogSplit, UniverseCatalogEntry, UniverseCatalogInspector, UniverseDatabaseMark, UniverseDatabaseSourceIcon } from '../design-system/components/universe';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';

type Connection = { version?: number; credential_state?: 'READY' | 'REKEY_REQUIRED' | 'UNVERIFIED'; effective_role?: string; connection_id: string; connection_name: string; connection_type: string; server_host: string; server_port: number; database_name: string; login_username: string | null; is_active: boolean; encrypt_transport: boolean; trust_server_certificate: boolean; created_at?: string };
type CatalogItem = { id: string; label: string; category: string; description: string; capabilities: string[]; enabled: boolean };
const BASE = nativeTrial ? '/voice-api/api/studio/native-connections' : '/voice-api/api/studio/connections';
const connectionErrors: Record<string, string> = {
  REDSHIFT_CONNECTION_FAILED: 'Redshift connection failed. Verify endpoint, TLS and read-only credentials.',
  REDSHIFT_SERVER_UNVERIFIED: 'The server did not identify itself as Amazon Redshift.',
  SQL_PRIVATE_DESTINATION_DISABLED: 'Koneksi ke jaringan privat belum diaktifkan di server. Hubungi administrator untuk memeriksa konfigurasi Data Studio.',
  UNTRUSTED_CERT_DISABLED: 'SQL Server certificate verification is required. Use a trusted certificate with Trust Server Certificate disabled, or ask the administrator to configure a host-specific local trial exception. The connection remains inactive.',
  SQL_OPENSSL_UNAVAILABLE: 'Driver SQL Server belum dapat memuat OpenSSL. Mulai ulang backend lokal.',
  SQL_TLS_CERTIFICATE_UNTRUSTED: 'Sertifikat SQL Server tidak dipercaya atau nama server tidak cocok.',
  SQL_TLS_NEGOTIATION_FAILED: 'Negosiasi TLS dengan SQL Server gagal.',
  SQL_LOGIN_FAILED: 'SQL Server menolak login. Periksa username dan password sumber.',
  SQL_DATABASE_UNAVAILABLE: 'Database sumber tidak ditemukan atau akun tidak punya akses.',
  SQL_HOST_UNREACHABLE: 'Host atau port SQL Server tidak dapat dijangkau.',
  SQL_CONNECTION_TIMEOUT: 'Waktu tunggu koneksi ke SQL Server habis.',
  POSTGRESQL_LOGIN_REJECTED: 'PostgreSQL menolak login. Gunakan username dan password untuk sumber PostgreSQL yang ini.',
  POSTGRESQL_TLS_FAILED: 'Verifikasi TLS PostgreSQL gagal. Periksa nama server dan sertifikat yang dipakai oleh trial.',
  POSTGRESQL_CLIENT_NOT_ALLOWED: 'PostgreSQL menolak koneksi dari alamat klien ini. Periksa aturan akses sumber untuk pengguna dan database ini.',
  POSTGRESQL_DATABASE_UNAVAILABLE: 'Database PostgreSQL tidak ditemukan atau akun tidak memiliki izin untuk terhubung.',
  POSTGRESQL_CONNECT_TIMEOUT: 'Waktu tunggu koneksi ke PostgreSQL habis.',
  POSTGRESQL_HOST_UNREACHABLE: 'Host atau port PostgreSQL tidak dapat dijangkau.',
  AZURE_SQL_HOST_INVALID: 'Gunakan hostname Azure SQL *.database.windows.net.',
  RELATIONAL_TLS_REQUIRED: 'TLS dan verifikasi sertifikat wajib untuk koneksi ini.',
  RELATIONAL_CONNECTION_FAILED: 'Koneksi gagal. Periksa host, TLS, database, dan kredensial.',
  RELATIONAL_DRIVER_NOT_INSTALLED: 'Driver PyMySQL belum tersedia pada backend.',
  BIGQUERY_TLS_REQUIRED: 'BigQuery wajib menggunakan HTTPS.',
  BIGQUERY_CONNECTION_INVALID: 'Periksa Google Cloud Project ID, Dataset ID, email Service Account, dan JSON key.',
  BIGQUERY_SERVICE_ACCOUNT_JSON_INVALID: 'Service Account JSON tidak valid atau email tidak cocok.',
  BIGQUERY_DRIVER_NOT_INSTALLED: 'Python dependency google-cloud-bigquery belum terpasang pada backend.',
  BIGQUERY_PERMISSION_DENIED: 'Service Account tidak memiliki izin membaca BigQuery dataset ini.',
  BIGQUERY_DATASET_NOT_FOUND: 'Dataset BigQuery tidak ditemukan atau tidak dapat diakses.',
  BIGQUERY_UNAVAILABLE: 'Layanan BigQuery sedang tidak tersedia.',
  NATIVE_CONNECTION_REKEY_REQUIRED: 'Masukkan kredensial pada Edit / Rekey sebelum mengaktifkan koneksi.',
  NATIVE_CONNECTION_INACTIVE: 'Aktifkan koneksi sebelum membuka sumber.',
  NATIVE_CONNECTION_TEST_FAILED: 'Koneksi sumber gagal diuji. Periksa host, TLS, database, username, dan password.',
  NATIVE_CONNECTION_ACCESS_DENIED: 'Hanya pemilik atau administrator yang dapat mengganti kredensial koneksi.',
  NATIVE_CONNECTION_CHANGED: 'Koneksi baru saja diperbarui. Muat ulang sebelum melanjutkan.',
  NATIVE_CONNECTION_USED_BY_DATASET: 'Koneksi masih digunakan oleh dataset aktif. Pindahkan sumber dataset atau arsipkan dataset tersebut terlebih dahulu.',
  NATIVE_CONNECTION_USED_BY_PIPELINE: 'Koneksi masih digunakan sebagai tujuan pipeline aktif. Ganti tujuan atau arsipkan pipeline terlebih dahulu.',
  NATIVE_CONNECTION_ACTIVE_EDIT_DISABLED: 'Koneksi aktif belum dapat diedit melalui trial native.',
  STUDIO_CONNECTION_ENCRYPTION_UNAVAILABLE: 'Konfigurasi kunci enkripsi koneksi belum tersedia pada backend. Muat ulang backend dengan konfigurasi existing.',
  TYPESENSE_METADATA_POLICY_MISMATCH: 'SQL masih menolak konfigurasi Typesense ini. Pastikan patch 032 berhasil dijalankan pada database yang digunakan backend.',
  TYPESENSE_METADATA_ACTOR_INVALID: 'User sesi ini tidak dikenali sebagai user aktif pada database metadata.',
  TYPESENSE_METADATA_SECRET_REQUIRED: 'SQL belum menerima kredensial Typesense yang terenkripsi.',
  TYPESENSE_METADATA_ACCESS_DENIED: 'User ini belum memiliki izin memperbarui metadata koneksi Typesense.',
  STUDIO_CONNECTION_DUPLICATE: 'Nama koneksi sudah digunakan. Pilih nama lain atau edit koneksi yang sudah ada.',
  STUDIO_CONNECTION_SCHEMA_MISMATCH: 'Struktur tabel metadata SQL belum sesuai dengan prosedur penyimpan koneksi.',
  STUDIO_CONNECTION_GATEWAY_UNSUPPORTED: 'Gateway BEAM belum mengenali prosedur atau mode penyimpanan koneksi ini.',
  STUDIO_CONNECTION_CONSTRAINT_REJECTED: 'Aturan tabel SQL menolak metadata koneksi ini. Periksa constraint koneksi dan audit.',
  STUDIO_CONNECTION_METADATA_DENIED: 'Akun layanan backend belum memiliki izin mengeksekusi prosedur metadata SQL.',
  TYPESENSE_HOST_BLOCKED: 'Host Typesense belum diizinkan atau belum dapat ditemukan. Periksa izin host pada backend dan dispatcher.',
  TYPESENSE_HTTP_NOT_ALLOWED: 'HTTP belum diizinkan untuk alamat dan port Typesense ini.',
  TYPESENSE_TLS_REQUIRED: 'Port ini tidak melayani HTTPS. Untuk server HTTP internal yang sudah diizinkan, matikan HTTPS.',
  TYPESENSE_CERTIFICATE_INVALID: 'Sertifikat HTTPS Typesense tidak valid atau belum dipercaya oleh backend.',
  TYPESENSE_TLS_FAILED: 'Negosiasi HTTPS Typesense gagal. Periksa endpoint dan konfigurasi TLS server.',
  TYPESENSE_AUTH_FAILED: 'API key Typesense ditolak atau tidak memiliki izin membaca collections.',
  TYPESENSE_TRANSPORT_UNCERTAIN: 'Server Typesense belum dapat dihubungi. Periksa host, port, dan jaringan.',
};
function csrf() { const entry = document.cookie.split('; ').find(v => v.startsWith('core_csrf=')); return entry ? decodeURIComponent(entry.substring('core_csrf='.length)) : ''; }
async function api(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const res = await fetch(BASE + path, { method, credentials: 'include', cache: 'no-store', signal, headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({ success: false, code: `HTTP_${res.status}` }));
  if (!res.ok || data.success === false) throw Object.assign(new Error(String(data.code || data.message || `HTTP_${res.status}`)), { httpStatus: res.status });
  return data;
}
export default function Connections({ active = true, userId }: { active?: boolean; userId?:string }) {
  const { language } = useSpotlightLanguage();
  const en = language === 'en';
  const [restored] = useState(() => readNavigation<{view?:'universe'|'list'; groupFilter?:string; selectedId?:string; catalogOpen?:boolean; adding?:boolean; editingId?:string; connector?:string}>('studio-connections',userId));
  const restorePending = useRef(!!restored?.adding);
  const [view, setView] = useState<'universe'|'list'>(restored?.view === 'list' ? 'list' : 'universe');
  const [groupFilter, setGroupFilter] = useState(restored?.groupFilter ?? 'all');
  const [preview, setPreview] = useState<string|null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [items, setItems] = useState<Connection[]>([]);
  const [form, setForm] = useState<Form>(empty);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(!!restored?.catalogOpen);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogCategory, setCatalogCategory] = useState('All');
  const [selectedConnector, setSelectedConnector] = useState('sqlserver');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const requestSequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) { setNotice(''); setError(''); return; }
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(timer);
  }, [active, notice]);
  const [search, setSearch] = useState('');
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(restored?.selectedId ?? null);
  const [formDirty, setFormDirty] = useState(false);
  const [status, setStatus] = useState('all');
  const [showArchive,setShowArchive] = useState(false);
  const [impact,setImpact]=useState<Connection|null>(null);
  const [archiveTarget,setArchiveTarget] = useState<Connection|null>(null);
  const catalogItems = useMemo(() => catalog.filter(item => (catalogCategory === 'All' || connectionGroup(item.id) === catalogCategory) && (item.label + ' ' + item.description).toLowerCase().includes(catalogQuery.trim().toLowerCase())), [catalog, catalogCategory, catalogQuery]);
  const catalogGroups = useMemo(() => connectionGroups.map(group => ({...group, items: catalogItems.filter(item => connectionGroup(item.id) === group.id)})).filter(group => group.items.length > 0), [catalogItems]);
  const activeCount = items.filter(item => item.is_active).length;
  const selectedConnection = items.find(item => item.connection_id === selectedConnectionId);
  const canManageConnection = !nativeTrial || selectedConnection?.effective_role === 'OWNER' || selectedConnection?.effective_role === 'ADMIN';
  const rekeyRequired = nativeTrial && items.some(item => item.connection_id === editingId && item.credential_state === 'REKEY_REQUIRED');
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter(item => (groupFilter === 'all' || connectionGroup(item.connection_type) === groupFilter) && (status === 'all' || (status === 'active') === item.is_active) &&
      [item.connection_name, item.server_host, item.database_name, item.connection_type].some(value => String(value ?? '').toLowerCase().includes(query)));
  }, [items, search, status, groupFilter]);
  const reload = useCallback(async (signal?: AbortSignal) => {
    const request = ++requestSequence.current;
    setLoading(true); setError(''); setLoadFailed(false);
    try {
      const result = await api(showArchive ? '?visibility=archived' : '', 'GET', undefined, signal);
      if (signal?.aborted || request !== requestSequence.current) return;
      const value = result.data;
      const next = Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : [];
      setItems(next);
      setSelectedConnectionId(id => next.some((item: Connection) => item.connection_id === id) ? id : null);
      setHasLoaded(true);
    } catch (e) {
      if (!signal?.aborted && request === requestSequence.current) {
        const status = (e as { httpStatus?: number } | null)?.httpStatus;
        if (status === 401 || status === 403) { setItems([]); setSelectedConnectionId(null); setHasLoaded(false); }
        setLoadFailed(true); setError(e instanceof Error ? e.message : 'Gagal memuat koneksi');
      }
    } finally { if (!signal?.aborted && request === requestSequence.current) setLoading(false); }
  }, [showArchive]);
  const reloadCatalog = useCallback((signal?: AbortSignal) => {
    setCatalogError('');
    return api('/connector-capabilities', 'GET', undefined, signal).then(result => {
      if (signal?.aborted) return;
      const raw = result.data || {};
      const labels: Record<string, string> = { typesense: 'Typesense', sqlserver: 'SQL Server', postgresql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', azure_sql: 'Microsoft Azure SQL Database', oracle: 'Oracle Database', mongodb:'MongoDB', snowflake:'Snowflake', redshift:'Amazon Redshift', bigquery: 'Google BigQuery', firebase: 'Firebase', rest: 'REST API', csv: 'CSV / Excel' };
      const categories: Record<string, string> = { typesense:'API', snowflake:'Cloud', redshift:'Cloud', azure_sql:'Cloud', bigquery: 'Cloud', firebase: 'Cloud', rest: 'API', csv: 'File' };
      const entries = Object.entries(raw).map(([id, value]) => ({ id, label: labels[id] || id, category: categories[id] || 'Database', description: ({sqlserver:'Microsoft relational database', postgresql:'Open-source relational database', azure_sql:'Managed cloud SQL database', mysql:'Relational database', mariadb:'Open-source relational database', bigquery:'Cloud analytics warehouse', typesense:'Search and discovery engine', oracle:'Enterprise relational database', mongodb:'Document database', snowflake:'Cloud data warehouse', redshift:'AWS cloud data warehouse'} as Record<string,string>)[id] || 'Data source connector', capabilities: Array.isArray(value) ? value.map(String) : [], enabled: Array.isArray(value) && value.includes('test') }));
      if (nativeTrial) for (const id of enterprisePreviews) { if (!entries.some(item => item.id === id)) entries.push({id,label:labels[id],category:categories[id] || 'Database',description: id === 'oracle' ? 'Enterprise relational database' : id === 'mongodb' ? 'Document database' : 'Cloud data warehouse',capabilities:[],enabled:false}); }
      if (nativeTrial) for (const [id, spec] of Object.entries(universalPreviews)) { if (!entries.some(item=>item.id===id)) entries.push({id,label:sourceLabels[id],category:spec.category,description:spec.description,capabilities:[],enabled:false}); }
      setCatalog(entries.sort((a,b) => a.label.localeCompare(b.label)));
    }).catch(() => {
      if (!signal?.aborted) setCatalogError('Daftar pilihan konektor gagal dimuat.');
    });
  }, []);
  useLayoutEffect(() => {
    if (!active) { requestSequence.current++; setLoading(true); setHasLoaded(false); setItems([]); setSelectedConnectionId(null); setView('universe'); setShowArchive(false); setPreview(null); return; }
    const controller = new AbortController();
    void reload(controller.signal);
    void reloadCatalog(controller.signal);
    return () => controller.abort();
  }, [active, reload, reloadCatalog]);
  function changeView(next: 'universe' | 'list', archived = false) {
    if (archived !== showArchive) {
      requestSequence.current++;
      setItems([]); setSelectedConnectionId(null); setHasLoaded(false); setLoading(true);
      setSearch(''); setStatus('all');
    }
    setGroupFilter('all');
    setShowArchive(archived);
    setView(next);
  }
  function openCatalog() { setAdding(false); setCatalogOpen(true); setCatalogQuery(''); setCatalogCategory('All'); setSelectedConnector('sqlserver'); }
  function chooseConnector(id: string) { setFormDirty(false); const item = catalog.find(c => c.id === id); if (nativeTrial && universalPreviews[id] && !item?.enabled) {setPreview(id);setCatalogOpen(false);return;} if (!item?.enabled && !(nativeTrial && enterprisePreviews.has(id))) return; setEditingId(null); setSelectedConnector(id); setForm({...empty,server_port:connectorPort(id),database_name:id === 'typesense' ? 'typesense' : '',login_username:id === 'typesense' ? 'api-key' : ''}); setCatalogOpen(false); setAdding(true); }
  function startEdit(item: Connection) {
    setFormDirty(false);
    setCatalogOpen(false);
    setError('');
    setNotice('');
    setEditingId(item.connection_id);
    setSelectedConnector(item.connection_type.toLowerCase());
    setForm({ connection_name:item.connection_name,server_host:item.server_host,server_port:item.server_port,database_name:item.database_name,login_username:item.login_username ?? '',password:'',encrypt_transport:item.encrypt_transport,trust_server_certificate:item.trust_server_certificate,connection_timeout_seconds:(item as Connection & {connection_timeout_seconds?:number}).connection_timeout_seconds ?? 10 });
    setAdding(true);
  }
  useEffect(() => {
    if (!active || !restorePending.current || !hasLoaded || !catalog.length) return;
    restorePending.current = false;
    if (restored?.editingId) { const item = items.find(row => row.connection_id === restored.editingId); if (item) startEdit(item); }
    else if (restored?.connector) chooseConnector(restored.connector);
  }, [active,hasLoaded,catalog,items,restored]);
  useEffect(() => {
    if (!active || restorePending.current) return;
    writeNavigation('studio-connections',userId,{view,groupFilter,selectedId:selectedConnectionId,catalogOpen,adding,editingId,connector:selectedConnector});
  }, [active,userId,view,groupFilter,selectedConnectionId,catalogOpen,adding,editingId,selectedConnector]);
  useEffect(() => { if (!adding || !formDirty) return; const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; }; window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn); },[adding,formDirty]);
  const update = <K extends keyof Form>(key: K, value: Form[K]) => { setFormDirty(true); setForm(prev => ({ ...prev, [key]: value })); };
  async function test() { if (enterprisePreviews.has(selectedConnector)) return; setBusy(true); setNotice(''); setError(''); try { const result = await api('/test', 'POST', {...form, connector_type:selectedConnector}); setNotice(result.message || result.data?.message || 'Test connection berhasil.'); } catch(e) { setError(e instanceof Error ? e.message : 'Test connection gagal'); } finally { setBusy(false); } }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (enterprisePreviews.has(selectedConnector)) return;
    setBusy(true); setNotice(''); setError('');
    try {
      const result = await api(editingId ? `/${encodeURIComponent(editingId)}` : '', editingId ? 'PATCH' : 'POST',
        {...form,connector_type:selectedConnector});
      if (nativeTrial) {
        const savedId = editingId ?? result.connection_id;
        if (typeof savedId === 'string') setSelectedConnectionId(savedId);
        setNotice('Koneksi tersimpan. Pilih Test & Activate untuk menguji login dengan kredensial tersimpan dan mengaktifkan koneksi.');
      } else {
        setNotice(editingId ? 'Connection berhasil diperbarui.' : 'Connection berhasil ditambahkan.');
      }
      setEditingId(null); setAdding(false); setFormDirty(false); setForm(empty);
      await reload();
    } catch(e) { setError(e instanceof Error ? e.message : 'Gagal menyimpan koneksi'); }
    finally { setBusy(false); }
  }
  async function changeArchive(item: Connection, archived: boolean) {
    if (busy || !item.version) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api(`/${encodeURIComponent(item.connection_id)}/archive`, 'POST', { archived, expected_version: item.version });
      setItems(rows => rows.filter(row => row.connection_id !== item.connection_id));
      setSelectedConnectionId(id => id === item.connection_id ? null : id);
      await reload();
      setNotice(archived ? 'Koneksi dipindahkan ke Arsip.' : 'Koneksi dipulihkan. Pilih Test & Activate sebelum digunakan.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Arsip koneksi gagal diperbarui.');
    } finally {
      setBusy(false);
    }
  }
  async function toggle(item: Connection) { setBusy(true); setError(''); setNotice(''); try { await api(`/${encodeURIComponent(item.connection_id)}/active`, 'PATCH', { is_active: !item.is_active }); setNotice(`Connection ${item.connection_name} diperbarui.`); await reload(); } catch(e) { setError(e instanceof Error ? e.message : 'Gagal memperbarui status'); } finally { setBusy(false); } }
  return <section className={`connections-page${!adding && !catalogOpen && !preview && view === 'list' ? ' is-connection-list' : ''}${catalogOpen ? ' is-connector-catalog' : ''}`} aria-labelledby="connections-title">
    <div className="connections-wrap">
      <UniverseCatalogHeader id="connections-title" title={en ? 'Connections' : 'Koneksi'} count={loading && !hasLoaded ? '—' : items.length} hint={nativeTrial ? 'Trial PostgreSQL Native' : (en ? 'Data source catalog' : 'Katalog sumber data')}
        actions={<><button type="button" className="universe-refresh-icon u-dataset-action" disabled={loading || busy} onClick={() => void reload()} aria-label={en ? 'Refresh' : 'Muat ulang'} data-tooltip={en ? 'Refresh' : 'Muat ulang'}>↻</button><button type="button" className="u-dataset-action is-primary" disabled={showArchive || busy} aria-expanded={adding || catalogOpen || !!preview} aria-controls="connection-form" onClick={() => { if (adding || catalogOpen || preview) {setAdding(false);setCatalogOpen(false);setPreview(null);} else openCatalog(); }}>{adding || catalogOpen || preview ? (en ? '× Close' : '× Tutup') : (en ? '+ New connection' : '+ Koneksi baru')}</button></>}/>

      {active && ((!loading && error) || notice) && <div className="connection-floating-notifications">
        {!loading && error && <div role="alert" className="connection-floating-toast is-error"><span className="connection-toast-symbol" aria-hidden="true">!</span><div className="connection-toast-copy"><strong>Unable to complete request</strong><p>{connectionErrors[error] || error}</p></div><button type="button" aria-label="Dismiss error" onClick={()=>setError('')}>×</button></div>}
        {notice && <div role="status" className="connection-floating-toast is-success"><span className="connection-toast-symbol" aria-hidden="true">✓</span><div className="connection-toast-copy"><strong>Update berhasil</strong><p>{notice}</p></div><button type="button" aria-label="Dismiss notification" onClick={()=>setNotice('')}>×</button></div>}
      </div>}

      {catalogOpen && <section className="connection-catalog connector-icon-catalog" aria-label="Connector catalog">
        <UniverseHeader className="connection-catalog-header"><div><span className="connections-overline">CONNECTOR CATALOG</span><h2>Select a connector</h2><p>Choose a source or destination connector to configure.</p></div><button type="button" className="connections-button" onClick={() => setCatalogOpen(false)}><Icon name="close" /> Close</button></UniverseHeader>
        <UniverseToolbar className="connection-catalog-toolbar"><label className="connections-search"><Icon name="search" /><span className="connections-sr-only">Search connectors</span><input value={catalogQuery} onChange={e => setCatalogQuery(e.target.value)} placeholder="Search data sources..." /></label><div className="connection-catalog-categories">{[{id:'All',label:'All'}, ...connectionGroups.filter(group => catalog.some(item => connectionGroup(item.id) === group.id))].map(category => <button key={category.id} type="button" aria-pressed={catalogCategory === category.id} className={'connection-catalog-filter ' + (catalogCategory === category.id ? 'is-selected' : '')} onClick={() => setCatalogCategory(category.id)}>{category.label}</button>)}</div></UniverseToolbar>
        <div className="connector-group-scroll">{catalogGroups.map(group => <section className="connector-category-section" key={group.id} aria-label={group.label}><h3 className="connector-category-heading"><span className="connector-category-dot" style={{backgroundColor:group.color}} aria-hidden="true"/>{group.label}<span className="connector-category-count">{group.items.length}</span></h3><div className="connection-catalog-grid connector-icon-grid">{group.items.map(item => <button type="button" key={item.id} title={`${item.label} — ${item.description}`} disabled={!item.enabled && !(nativeTrial && (enterprisePreviews.has(item.id) || !!universalPreviews[item.id]))} className="connection-catalog-item" onClick={() => chooseConnector(item.id)}><span className="connection-catalog-icon"><UniverseDatabaseSourceIcon type={item.id}/></span><span className="connection-catalog-text"><strong>{item.label}</strong><small>{item.description}</small></span><span className={'connection-catalog-status ' + (item.enabled ? pendingConnectors.has(item.id) ? 'is-pending' : 'is-ready' : '')}>{item.enabled ? pendingConnectors.has(item.id) ? 'Pending validation' : 'Configure' : (enterprisePreviews.has(item.id) || !!universalPreviews[item.id]) ? 'Configuration preview' : 'Not yet available'}</span></button>)}</div></section>)}</div>
        {catalogError && <div className="connections-empty" role="alert"><p>{catalogError}</p><button type="button" className="connections-button" onClick={() => void reloadCatalog()}>Muat ulang pilihan</button></div>}
        {!catalogError && catalog.length > 0 && !catalogItems.length && <div className="connections-empty"><strong>No matching connectors</strong><p>Try another keyword or category.</p></div>}
        <p className="connection-catalog-note">Connectors marked Pending validation can be configured but have not completed live database testing.</p>
      </section>}
      {preview && <ConnectionPreview preview={preview} onBack={()=>{setPreview(null);openCatalog();}}/>}
      {adding && <ConnectionForm selectedConnector={selectedConnector} form={form} editingId={editingId}
        rekeyRequired={rekeyRequired} busy={busy} update={update} test={test} save={save} setError={setError}/>}

      {impact&&<ImpactDialog root={{kind:'connection',id:impact.connection_id,name:impact.connection_name}} onClose={()=>setImpact(null)}/>}
      {archiveTarget && <ArchiveConfirmation objectId={archiveTarget.connection_id} kind="koneksi" name={archiveTarget.connection_name}
        onCancel={()=>setArchiveTarget(null)}
        onConfirm={()=>{setArchiveTarget(null);void changeArchive(archiveTarget,true);}}/>}
      {!adding && !catalogOpen && !preview && <>
        <nav className="cu-tabs" aria-label="Connection views">
          <button type="button" disabled={busy} aria-pressed={view==='universe'} onClick={()=>changeView('universe')}>Connection Universe</button>
          <button type="button" disabled={busy} aria-pressed={view==='list'&&!showArchive} onClick={()=>changeView('list')}>Connection List</button>
          {nativeTrial && <button type="button" aria-pressed={showArchive} disabled={busy} onClick={()=>changeView('list',!showArchive)}>
            {showArchive?'← Koneksi terdaftar':'Arsip'}
          </button>}
        </nav>
        {view==='universe' ? <ConnectionUniverse items={items} unavailable={!hasLoaded && (loading||loadFailed)} onSelect={id=>{setGroupFilter(id);setSearch('');setStatus('all');setSelectedConnectionId(null);setView('list');}}/> : <>
        <UniverseToolbar className="connections-toolbar u-dataset-filters"><label className="connections-search"><Icon name="search" /><span className="connections-sr-only">Cari connections</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder={en ? 'Search connections, hosts, or databases…' : 'Cari koneksi, host, atau database…'} /></label><label className="connections-filter"><span className="connections-sr-only">Filter category</span><select aria-label="Filter category" value={groupFilter} onChange={e=>{setGroupFilter(e.target.value);setSelectedConnectionId(null);}}><option value="all">All categories</option>{connectionGroups.map(g=><option key={g.id} value={g.id}>{g.label}</option>)}</select></label><label className="connections-filter"><span className="connections-sr-only">Filter status</span><select value={status} onChange={e => setStatus(e.target.value)}><option value="all">{en ? 'All statuses' : 'Semua status'}</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label></UniverseToolbar>
        {loading && !hasLoaded ? <div className="studio-loading" role="status" aria-live="polite"><span className="studio-loading-spinner" aria-hidden="true" /><strong>Memuat Connections…</strong><span>Mengambil daftar sumber data terdaftar.</span></div> : loadFailed && !items.length ? <div className="connections-empty"><strong>Unable to load connections</strong><button type="button" className="connections-button" onClick={()=>void reload()}>Retry</button></div> : !items.length ? <div className="connections-empty"><strong>{showArchive?'Belum ada koneksi di arsip':'Belum ada koneksi'}</strong>{!showArchive&&<><p>Tambahkan sumber data pertama Anda untuk memulai.</p><button type="button" className="connections-button" onClick={openCatalog}>+ Koneksi baru</button></>}</div> : !filtered.length ? <div className="connections-empty"><strong>Tidak ada koneksi yang cocok</strong><p>Coba kata pencarian atau filter lainnya.</p></div> :
          <UniverseCatalogSplit className="connection-list-split" list={filtered.map(item=><div className="u-dataset-entry-shell" key={item.connection_id}>
            <UniverseCatalogEntry mark={<UniverseDatabaseMark type={item.connection_type} title={item.connection_type}/>} title={item.connection_name} subtitle={`${item.connection_type.toLowerCase() === 'bigquery' ? 'BigQuery · ' + item.server_host : (connectorLabels[item.connection_type.toLowerCase()] || item.connection_type) + ' · ' + item.server_host + ':' + item.server_port}`}
              metadata={[{label:'Database',value:item.database_name}]} badge={<span className={'u-dataset-badge '+(item.is_active?'is-active':'is-inactive')}>{showArchive?'ARSIP':item.is_active?'ACTIVE':'INACTIVE'}</span>}
              selected={item.connection_id===selectedConnectionId} onClick={()=>setSelectedConnectionId(item.connection_id)}/>
            {!showArchive && <div className="studio-ownership-grid-cell">
              {nativeTrial
                ? <NativeObjectSharing kind="CONNECTION" id={item.connection_id} compact onTransferred={()=>void reload()} objectName={item.connection_name}/>
                : <OwnershipGrid objectType="CONNECTION" objectId={item.connection_id}/>}
            </div>}
          </div>)} inspector={<UniverseCatalogInspector emptyHeading="Explore your connections" emptyDescription="Pilih koneksi di sebelah kiri untuk melihat konfigurasi, status, dan tindakan yang tersedia.">
            {selectedConnection && <div className="connection-inspector-deck">
              <div className="connection-inspector-body">
                <div className="connection-inspector-kicker">DATA INTELLIGENCE / INSPECTOR</div>
                <div className="connection-inspector-heading"><div className="connection-inspector-name"><h2>{selectedConnection.connection_name}</h2><small>{connectorLabels[selectedConnection.connection_type.toLowerCase()] || selectedConnection.connection_type}</small></div><div className="connection-inspector-mark" aria-hidden="true"><UniverseDatabaseMark type={selectedConnection.connection_type} title={selectedConnection.connection_type}/></div></div>
                {nativeTrial && !showArchive && <>
                  <div className="connection-inspector-section">OWNERSHIP &amp; ACCESS</div>
                  <NativeObjectSharing key={selectedConnection.connection_id} kind="CONNECTION" id={selectedConnection.connection_id}
                    compact onTransferred={()=>void reload()} objectName={selectedConnection.connection_name} showOwnerName/>
                  {lineageEnabled&&<button type="button" className="u-dataset-action" onClick={()=>setImpact(selectedConnection)}>Lineage &amp; Impact</button>}
                </>}
                <div className="connection-inspector-metrics">
                  <div><span>STATUS</span><strong className={selectedConnection.is_active ? 'connection-inspector-active' : ''}>{showArchive ? 'ARSIP' : selectedConnection.is_active ? 'ACTIVE' : 'INACTIVE'}</strong></div>
                  <div><span>CONNECTOR</span><strong>{connectorLabels[selectedConnection.connection_type.toLowerCase()] || selectedConnection.connection_type}</strong></div>
                  <div><span>DATABASE</span><strong>{selectedConnection.database_name || '—'}</strong></div>
                  <div><span>SECURITY</span><strong>{selectedConnection.encrypt_transport ? 'Encrypted' : 'Standard transport'}</strong></div>
                </div>
                <div className="connection-inspector-section">TECHNICAL DETAILS</div>
                <dl><dt>{selectedConnection.connection_type.toLowerCase() === 'bigquery' ? 'Project' : 'Server'}</dt><dd>{selectedConnection.connection_type.toLowerCase() === 'bigquery' ? selectedConnection.server_host : `${selectedConnection.server_host}:${selectedConnection.server_port}`}</dd>{canManageConnection && <><dt>Username</dt><dd>{selectedConnection.login_username || '—'}</dd></>}{nativeTrial && canManageConnection && <><dt>Credential</dt><dd>{selectedConnection.credential_state === 'READY' ? 'Vault ready' : selectedConnection.credential_state === 'UNVERIFIED' ? 'Tersimpan, belum diverifikasi' : 'Isi kredensial melalui Edit / Rekey'}</dd></>}</dl>
                {!nativeTrial && <div className="studio-ownership-inspector"><span>OWNER / ACCESS</span><OwnershipPicker objectType="CONNECTION" objectId={selectedConnection.connection_id}/></div>}
              </div>
              {canManageConnection && <div className="connection-inspector-dock"><div className="connection-inspector-section">CONNECTION DETAILS</div><div className="u-dataset-inspector-actions connection-inspector-buttons">{nativeTrial ? <>
                {!showArchive && <>
                  <button type="button" className="u-dataset-action" disabled={busy || selectedConnection.is_active} onClick={()=>startEdit(selectedConnection)}>Edit / Rekey</button>
                  <button type="button" className="u-dataset-action" disabled={busy || (!selectedConnection.is_active && selectedConnection.credential_state === 'REKEY_REQUIRED')}
                    onClick={()=>void toggle(selectedConnection)}>{selectedConnection.is_active ? 'Deactivate' : 'Test & Activate'}</button>
                </>}
                {selectedConnection.effective_role === 'OWNER' && selectedConnection.version && <button type="button"
                  className="u-dataset-action" aria-haspopup={showArchive?undefined:'dialog'} disabled={busy}
                  onClick={()=>{if(showArchive)void changeArchive(selectedConnection,false);else setArchiveTarget(selectedConnection);}}>
                  {showArchive?'Pulihkan':'Arsipkan'}
                </button>}
              </> : <><button type="button" className="u-dataset-action" disabled={busy} onClick={()=>startEdit(selectedConnection)}>Edit Connection</button><button type="button" className={selectedConnection.is_active ? "u-dataset-action is-danger" : "u-dataset-action is-success"} disabled={busy} onClick={()=>void toggle(selectedConnection)}>{selectedConnection.is_active?'Deactivate':'Activate'}</button></>}</div></div>}
            </div>}

          </UniverseCatalogInspector>}/>
        }
        </>}
      </>}
    </div>
  </section>;
}
