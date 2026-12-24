import type React from 'react';
import { UniverseDatabaseSourceIcon, UniverseField, UniverseForm, UniverseFormSection, UniverseHeader } from '../design-system/components/universe';
import { sourceLabels } from './ConnectionUniverse';
import { connectorLabels, enterprisePreviews, nativeTrial, pendingConnectors, universalPreviews, type Form } from './connectionFormData';

type IconName = 'database' | 'refresh' | 'plus' | 'search' | 'server' | 'shield' | 'arrow' | 'close';
export function Icon({ name }: { name: IconName }) {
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

export function ConnectionPreview({ preview, onBack, sample }: {
  preview: string;
  onBack?: () => void;
  sample?: Record<string, string>;
}) {
  return <section className="connection-catalog" aria-label="Configuration preview">
        <UniverseHeader className="connection-catalog-header"><div><span className="connections-overline">CONFIGURATION PREVIEW</span><h2>{sourceLabels[preview]}</h2><p>Planned connector. Backend and authentication are not enabled.</p></div><button type="button" className="connections-button" onClick={onBack}>Back to catalog</button></UniverseHeader>
        <div className="cu-preview-fields">{['Connection Name',...universalPreviews[preview].fields].map(field=><label key={field}>{field}<input disabled placeholder={sample?.[field] ?? field}/></label>)}</div>
        <p className="connection-catalog-note">Preview only. No credentials are accepted, no network requests are made, and nothing is saved.</p>
        <div className="connection-form-footer"><button type="button" className="connections-button" disabled>Test Connection</button><button type="button" className="connections-button" disabled>Save Connection</button></div>
      </section>;
}

type Props = {
  selectedConnector: string;
  form: Form;
  editingId?: string | null;
  rekeyRequired?: boolean;
  busy?: boolean;
  example?: boolean;
  update: <K extends keyof Form>(key: K, value: Form[K]) => void;
  test: () => void;
  save: (event: React.FormEvent) => void;
  setError: (message: string) => void;
};

// The live editor supplies all actions. The guide renders the same fields with inert sample values.
export function ConnectionForm({selectedConnector, form, editingId, rekeyRequired, busy, example, update, test, save, setError}: Props) {
  const credentialLabel = selectedConnector === 'bigquery' ? 'Service Account JSON' : selectedConnector === 'typesense' ? 'API key' : 'Password';
  return <UniverseForm id={example ? undefined : 'connection-form'} className="connection-form" onSubmit={save}>
        <div className="connection-form-heading"><div className="connection-form-title"><span className="connection-icon"><UniverseDatabaseSourceIcon type={selectedConnector}/></span><div><span className="connections-overline">{editingId ? 'EDIT DATA SOURCE' : 'NEW DATA SOURCE'}</span><h2>{editingId ? 'Edit' : 'New'} {connectorLabels[selectedConnector] || selectedConnector} Connection</h2><p>Tambahkan detail server dan kredensial untuk menghubungkan sumber data.</p></div></div><span className="connection-type-badge">{(connectorLabels[selectedConnector] || selectedConnector).toUpperCase()}</span></div>
        <UniverseFormSection className="connection-form-section"><div className="connection-section-label"><span>01</span> CONNECTION DETAILS</div>
          <div className="connection-form-grid">
            <Field label="Connection Name"><input required maxLength={150} value={form.connection_name} onChange={e => update('connection_name', e.target.value)} placeholder="e.g. Branch database" /></Field>
            <Field label={selectedConnector === 'bigquery' ? 'Google Cloud Project ID' : selectedConnector === 'snowflake' ? 'Account Identifier' : 'Server Host'}><input required maxLength={255} value={form.server_host} onChange={e => update('server_host', e.target.value)} placeholder={selectedConnector === 'bigquery' ? 'my-google-project' : selectedConnector === 'azure_sql' ? 'myserver.database.windows.net' : 'IP address or hostname'} /></Field>
            {selectedConnector !== 'bigquery' && <Field label="Port"><input required type="number" min={1} max={65535} value={form.server_port} onChange={e => update('server_port', Number(e.target.value))} /></Field>}
            {selectedConnector !== 'typesense' && <Field label={selectedConnector === 'bigquery' ? 'BigQuery Dataset ID (opsional)' : selectedConnector === 'oracle' ? 'Service Name' : 'Database'}><input required={selectedConnector !== 'bigquery'} maxLength={128} value={form.database_name} onChange={e => update('database_name', e.target.value)} placeholder={selectedConnector === 'bigquery' ? 'Kosongkan untuk memilih nanti' : 'Database name'} /></Field>}
            {selectedConnector === 'bigquery' && !form.database_name.trim() && <small>Pengguna koneksi ini dapat memilih semua dataset yang dapat diakses Service Account di proyek ini. Isi Dataset ID untuk membatasi akses.</small>}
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
              <input required={!editingId || rekeyRequired} type={example ? 'text' : 'password'} autoComplete="new-password"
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
      </UniverseForm>;
}
