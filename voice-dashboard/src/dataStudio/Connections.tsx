import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import ConnectionUniverse, { connectionGroup, connectionGroups, sourceLabels } from './ConnectionUniverse';
import OwnershipGrid from './OwnershipGrid';
import './ownership-all-modules.css';
import './connection-catalog-refinement.css';
import './connection-catalog-grid.css';
import './connection-inspector-deck.css';
import OwnershipPicker from './OwnershipPicker';
import NativeObjectSharing from './NativeObjectSharing';
import ArchiveConfirmation from './ArchiveConfirmation';
import { UniverseHeader, UniverseToolbar, UniverseForm, UniverseFormSection, UniverseField, UniverseCatalogHeader, UniverseCatalogSplit, UniverseCatalogEntry, UniverseCatalogInspector, UniverseDatabaseMark, UniverseDatabaseSourceIcon } from '../design-system/components/universe';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readNavigation, writeNavigation } from '../navigationSession';

type Connection = { version?: number; credential_state?: 'READY' | 'REKEY_REQUIRED' | 'UNVERIFIED'; effective_role?: string; connection_id: string; connection_name: string; connection_type: string; server_host: string; server_port: number; database_name: string; login_username: string; is_active: boolean; encrypt_transport: boolean; trust_server_certificate: boolean; created_at?: string };
type CatalogItem = { id: string; label: string; category: string; description: string; capabilities: string[]; enabled: boolean };
type Form = { connection_name: string; server_host: string; server_port: number; database_name: string; login_username: string; password: string; encrypt_transport: boolean; trust_server_certificate: boolean; connection_timeout_seconds: number };
const empty: Form = { connection_name: '', server_host: '', server_port: 1433, database_name: '', login_username: '', password: '', encrypt_transport: true, trust_server_certificate: false, connection_timeout_seconds: 10 };
const pendingConnectors = new Set(['bigquery', 'azure_sql', 'mysql', 'mariadb', 'redshift']);
const enterprisePreviews = new Set(['oracle','mongodb','snowflake']);
const universalPreviews: Record<string, {category:string; description:string; fields:string[]}> = {
 rest:{category:'API',description:'HTTP REST endpoints',fields:['Base URL','Authentication type','HTTP method']},
 odata:{category:'API',description:'OData enterprise services',fields:['Service root URL','OData version','Authentication type']},
 google_sheets:{category:'File',description:'Online spreadsheets',fields:['Spreadsheet ID','Sheet name','Google Cloud project ID']},
 azure_blob:{category:'Cloud',description:'Azure object storage',fields:['Storage account','Container','Blob prefix']},
 amazon_s3:{category:'Cloud',description:'AWS object storage',fields:['AWS region','Bucket','Object prefix']},
 sftp:{category:'File',description:'Secure file transfer',fields:['Server host','Port (22)','Remote directory','Username']},
};
const connectorLabels: Record<string,string> = {sqlserver:'SQL Server', postgresql:'PostgreSQL', typesense:'Typesense', bigquery:'Google BigQuery', azure_sql:'Microsoft Azure SQL Database', mysql:'MySQL', mariadb:'MariaDB', oracle:'Oracle Database', mongodb:'MongoDB', snowflake:'Snowflake', redshift:'Amazon Redshift'};
const nativeTrial = import.meta.env.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL === 'YES_LOCAL_ONLY';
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
type IconName = 'database' | 'refresh' | 'plus' | 'search' | 'server' | 'shield' | 'arrow' | 'close';
function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    search: <><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></>,
    server: <><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" /></>,
    shield: <><path d="M12 3 5 6v5c0 4.5 2.8 7.7 7 10 4.2-2.3 7-5.5 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></>,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
    close: <path d="M6 6l12 12M18 6 6 18" />,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <UniverseField className="connection-field"><span>{label}</span>{children}</UniverseField>;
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
  const [archiveTarget,setArchiveTarget] = useState<Connection|null>(null);
  const catalogItems = useMemo(() => catalog.filter(item => (catalogCategory === 'All' || connectionGroup(item.id) === catalogCategory) && (item.label + ' ' + item.description).toLowerCase().includes(catalogQuery.trim().toLowerCase())), [catalog, catalogCategory, catalogQuery]);
  const catalogGroups = useMemo(() => connectionGroups.map(group => ({...group, items: catalogItems.filter(item => connectionGroup(item.id) === group.id)})).filter(group => group.items.length > 0), [catalogItems]);
  const activeCount = items.filter(item => item.is_active).length;
  const selectedConnection = items.find(item => item.connection_id === selectedConnectionId);
  const rekeyRequired = nativeTrial && items.some(item => item.connection_id === editingId && item.credential_state === 'REKEY_REQUIRED');
  const credentialLabel = selectedConnector === 'bigquery' ? 'Service Account JSON' : selectedConnector === 'typesense' ? 'API key' : 'Password';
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
  function chooseConnector(id: string) { setFormDirty(false); const item = catalog.find(c => c.id === id); if (nativeTrial && universalPreviews[id] && !item?.enabled) {setPreview(id);setCatalogOpen(false);return;} if (!item?.enabled && !(nativeTrial && enterprisePreviews.has(id))) return; setEditingId(null); setSelectedConnector(id); setForm({...empty,server_port:id === 'typesense' || id === 'bigquery' || id === 'snowflake' ? 443 : id === 'oracle' ? 1521 : id === 'mongodb' ? 27017 : id === 'redshift' ? 5439 : id === 'postgresql' ? 5432 : id === 'mysql' || id === 'mariadb' ? 3306 : 1433,database_name:id === 'typesense' ? 'typesense' : '',login_username:id === 'typesense' ? 'api-key' : ''}); setCatalogOpen(false); setAdding(true); }
  function startEdit(item: Connection) {
    setFormDirty(false);
    setCatalogOpen(false);
    setError('');
    setNotice('');
    setEditingId(item.connection_id);
    setSelectedConnector(item.connection_type.toLowerCase());
    setForm({ connection_name:item.connection_name,server_host:item.server_host,server_port:item.server_port,database_name:item.database_name,login_username:item.login_username,password:'',encrypt_transport:item.encrypt_transport,trust_server_certificate:item.trust_server_certificate,connection_timeout_seconds:(item as Connection & {connection_timeout_seconds?:number}).connection_timeout_seconds ?? 10 });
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
      {preview && <section className="connection-catalog" aria-label="Configuration preview">
        <UniverseHeader className="connection-catalog-header"><div><span className="connections-overline">CONFIGURATION PREVIEW</span><h2>{sourceLabels[preview]}</h2><p>Planned connector. Backend and authentication are not enabled.</p></div><button type="button" className="connections-button" onClick={()=>{setPreview(null);openCatalog();}}>Back to catalog</button></UniverseHeader>
        <div className="cu-preview-fields">{['Connection Name',...universalPreviews[preview].fields].map(field=><label key={field}>{field}<input disabled placeholder={field}/></label>)}</div>
        <p className="connection-catalog-note">Preview only. No credentials are accepted, no network requests are made, and nothing is saved.</p>
        <div className="connection-form-footer"><button type="button" className="connections-button" disabled>Test Connection</button><button type="button" className="connections-button" disabled>Save Connection</button></div>
      </section>}
      {adding && <UniverseForm id="connection-form" className="connection-form" onSubmit={save}>
        <div className="connection-form-heading"><div className="connection-form-title"><span className="connection-icon"><UniverseDatabaseSourceIcon type={selectedConnector}/></span><div><span className="connections-overline">{editingId ? 'EDIT DATA SOURCE' : 'NEW DATA SOURCE'}</span><h2>{editingId ? 'Edit' : 'New'} {connectorLabels[selectedConnector] || selectedConnector} Connection</h2><p>Tambahkan detail server dan kredensial untuk menghubungkan sumber data.</p></div></div><span className="connection-type-badge">{(connectorLabels[selectedConnector] || selectedConnector).toUpperCase()}</span></div>
        <UniverseFormSection className="connection-form-section"><div className="connection-section-label"><span>01</span> CONNECTION DETAILS</div>
          <div className="connection-form-grid">
            <Field label="Connection Name"><input required maxLength={150} value={form.connection_name} onChange={e => update('connection_name', e.target.value)} placeholder="e.g. Branch database" /></Field>
            <Field label={selectedConnector === 'bigquery' ? 'Google Cloud Project ID' : selectedConnector === 'snowflake' ? 'Account Identifier' : 'Server Host'}><input required maxLength={255} value={form.server_host} onChange={e => update('server_host', e.target.value)} placeholder={selectedConnector === 'bigquery' ? 'my-google-project' : selectedConnector === 'azure_sql' ? 'myserver.database.windows.net' : 'IP address or hostname'} /></Field>
            {selectedConnector !== 'bigquery' && <Field label="Port"><input required type="number" min={1} max={65535} value={form.server_port} onChange={e => update('server_port', Number(e.target.value))} /></Field>}
            {selectedConnector !== 'typesense' && <Field label={selectedConnector === 'bigquery' ? 'BigQuery Dataset ID' : selectedConnector === 'oracle' ? 'Service Name' : 'Database'}><input required maxLength={128} value={form.database_name} onChange={e => update('database_name', e.target.value)} placeholder={selectedConnector === 'bigquery' ? 'analytics_dataset' : 'Database name'} /></Field>}
          </div>
        </UniverseFormSection>
        <UniverseFormSection className="connection-form-section"><div className="connection-section-label"><span>02</span> AUTHENTICATION &amp; SECURITY</div>
          <div className="connection-form-grid">
            {selectedConnector !== 'typesense' && <Field label={selectedConnector === 'bigquery' ? 'Service Account Email' : 'Database Username'}><input required maxLength={255} autoComplete="off" value={form.login_username} onChange={e => update('login_username', e.target.value)} placeholder={selectedConnector === 'bigquery' ? 'account@project.iam.gserviceaccount.com' : 'Username'} /></Field>}
            {!enterprisePreviews.has(selectedConnector) && <Field label={credentialLabel}>
              {selectedConnector === 'bigquery' ? <>
                <input required={!editingId || rekeyRequired} type="file" accept=".json,application/json"
                  onChange={e => { const file = e.target.files?.[0]; if (!file) return;
                    if (file.size > 10000) { setError('File Service Account JSON terlalu besar (maksimum 10 KB).'); return; }
                    void file.text().then(content => { update('password', content); setError(''); }).catch(() => setError('Gagal membaca file Service Account JSON.'));
                  }} />
                <small>{form.password ? 'File JSON siap digunakan (isi tidak ditampilkan).' : editingId && !rekeyRequired ? 'Opsional: pilih JSON baru hanya untuk rekey.' : 'Pilih file Service Account JSON dari perangkat Anda.'}</small>
              </> :
              <input required={!editingId || rekeyRequired} type="password" autoComplete="new-password"
                value={form.password} onChange={e => update('password', e.target.value)}
                placeholder={editingId && !rekeyRequired ? 'Biarkan kosong untuk memakai kredensial tersimpan' : credentialLabel}
                aria-describedby={rekeyRequired ? 'connection-rekey-hint' : undefined} />}
              {rekeyRequired && <small id="connection-rekey-hint">Masukkan kredensial sumber untuk koneksi impor ini.</small>}
            </Field>}
            {selectedConnector === 'mongodb' && <Field label="Authentication Database"><input disabled placeholder="admin" /></Field>}
            {selectedConnector === 'snowflake' && <><Field label="Warehouse"><input disabled placeholder="COMPUTE_WH" /></Field><Field label="Schema"><input disabled placeholder="PUBLIC" /></Field><Field label="Role"><input disabled placeholder="ANALYTICS_READER" /></Field></>}
            <Field label="Timeout (seconds)"><input required type="number" min={1} max={60} value={form.connection_timeout_seconds} onChange={e => update('connection_timeout_seconds', Number(e.target.value))} /></Field>
          </div>
          <div className="connection-security">
            <Icon name="shield" />
            <div>
              <strong>Transport security</strong>
              <div className="connection-checkboxes">
                <label>
                  <input type="checkbox" disabled={pendingConnectors.has(selectedConnector) || enterprisePreviews.has(selectedConnector)} checked={form.encrypt_transport} onChange={e => update('encrypt_transport', e.target.checked)} />
                  {selectedConnector === 'bigquery' ? 'HTTPS (wajib)' : selectedConnector === 'typesense' ? 'HTTPS' : `Encrypt Transport${nativeTrial && selectedConnector === 'sqlserver'
                    ? form.encrypt_transport ? ' (Mandatory)' : ' (Optional)'
                    : ''}`}
                </label>
                {selectedConnector === 'sqlserver' && <label>
                  <input type="checkbox" checked={form.trust_server_certificate} onChange={e => update('trust_server_certificate', e.target.checked)} />
                  Trust Server Certificate (development only)
                </label>}
              </div>
              {nativeTrial && selectedConnector === 'sqlserver' && !form.encrypt_transport && (
                <small>Mode Optional mengenkripsi paket login. Data setelah login dapat dikirim tanpa enkripsi sesi.</small>
              )}
              {pendingConnectors.has(selectedConnector) && selectedConnector !== 'bigquery' && <small>Pending live validation · TLS verification required · Database username/password only · ETL and saved datasets not enabled.</small>}
              {selectedConnector === 'bigquery' && <small>Read-only metadata dan preview tabel terbatas. Tidak menjalankan BigQuery SQL job atau ETL; akses tetap mengikuti IAM Service Account.</small>}
              {selectedConnector === 'typesense' && !form.encrypt_transport && <small>HTTP internal · API key dikirim tanpa enkripsi.</small>}
            </div>
          </div>
        </UniverseFormSection>
        <div className="connection-form-footer">
          <p>{enterprisePreviews.has(selectedConnector) ? 'Configuration preview only. Network adapter not enabled; no credentials are saved.' : selectedConnector === 'redshift' ? 'Pending live validation. Test and save only; discovery, preview and ETL not enabled.' : nativeTrial ? 'Simpan konfigurasi, lalu pilih Test & Activate pada detail koneksi.' : 'Uji koneksi sebelum menyimpan konfigurasi.'}</p>
          <div>
            <button type="button" disabled={busy || !form.password || enterprisePreviews.has(selectedConnector)} className="connections-button" onClick={() => void test()}>{busy ? 'Processing...' : 'Test Connection'}</button>
            <button type="submit" disabled={busy || enterprisePreviews.has(selectedConnector)} className="connections-button connections-button-primary">
              {busy ? 'Processing...' : rekeyRequired ? 'Simpan kredensial' : editingId ? 'Update Connection' : 'Save Connection'} <Icon name="arrow" />
            </button>
          </div>
        </div>
      </UniverseForm>}

      {archiveTarget && <ArchiveConfirmation kind="koneksi" name={archiveTarget.connection_name}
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
            {!nativeTrial && <div className="studio-ownership-grid-cell"><OwnershipGrid objectType="CONNECTION" objectId={item.connection_id}/></div>}
          </div>)} inspector={<UniverseCatalogInspector emptyHeading="Explore your connections" emptyDescription="Pilih koneksi di sebelah kiri untuk melihat konfigurasi, status, dan tindakan yang tersedia.">
            {selectedConnection && <div className="connection-inspector-deck">
              <div className="connection-inspector-body">
                <div className="connection-inspector-kicker">DATA INTELLIGENCE / INSPECTOR</div>
                <div className="connection-inspector-heading"><div className="connection-inspector-name"><h2>{selectedConnection.connection_name}</h2><small>{connectorLabels[selectedConnection.connection_type.toLowerCase()] || selectedConnection.connection_type}</small></div><div className="connection-inspector-mark" aria-hidden="true"><UniverseDatabaseMark type={selectedConnection.connection_type} title={selectedConnection.connection_type}/></div></div>
                <div className="connection-inspector-metrics">
                  <div><span>STATUS</span><strong className={selectedConnection.is_active ? 'connection-inspector-active' : ''}>{showArchive ? 'ARSIP' : selectedConnection.is_active ? 'ACTIVE' : 'INACTIVE'}</strong></div>
                  <div><span>CONNECTOR</span><strong>{connectorLabels[selectedConnection.connection_type.toLowerCase()] || selectedConnection.connection_type}</strong></div>
                  <div><span>DATABASE</span><strong>{selectedConnection.database_name || '—'}</strong></div>
                  <div><span>SECURITY</span><strong>{selectedConnection.encrypt_transport ? 'Encrypted' : 'Standard transport'}</strong></div>
                </div>
                <div className="connection-inspector-section">TECHNICAL DETAILS</div>
                <dl><dt>{selectedConnection.connection_type.toLowerCase() === 'bigquery' ? 'Project' : 'Server'}</dt><dd>{selectedConnection.connection_type.toLowerCase() === 'bigquery' ? selectedConnection.server_host : `${selectedConnection.server_host}:${selectedConnection.server_port}`}</dd><dt>Username</dt><dd>{selectedConnection.login_username || '—'}</dd>{nativeTrial && <><dt>Credential</dt><dd>{selectedConnection.credential_state === 'READY' ? 'Vault ready' : selectedConnection.credential_state === 'UNVERIFIED' ? 'Tersimpan, belum diverifikasi' : 'Isi kredensial melalui Edit / Rekey'}</dd></>}</dl>
                <div className="connection-inspector-section">OWNERSHIP &amp; ACCESS</div>
                {nativeTrial ? <NativeObjectSharing key={selectedConnection.connection_id} kind="CONNECTION" id={selectedConnection.connection_id}/> : <div className="studio-ownership-inspector"><span>OWNER / ACCESS</span><OwnershipPicker objectType="CONNECTION" objectId={selectedConnection.connection_id}/></div>}
              </div>
              {(!nativeTrial || selectedConnection.effective_role === 'OWNER' || selectedConnection.effective_role === 'ADMIN') && <div className="connection-inspector-dock"><div className="connection-inspector-section">CONNECTION DETAILS</div><div className="u-dataset-inspector-actions connection-inspector-buttons">{nativeTrial ? <>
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
