import { useState } from 'react';
import type { State } from './model';
import { readLegacyWorkspace, readWorkspaceArchive } from './workspaceRepository';

export function WorkspaceImport({ onImport }: { onImport: (data: State) => void }) {
  const [legacy] = useState(readLegacyWorkspace);
  const [selected, setSelected] = useState<State | null>(null);
  const [error, setError] = useState('');
  return <details className="ea-panel ea-workspace-import">
    <summary>Impor data EA yang sudah ada</summary>
    <p>Impor tersedia saat workspace PostgreSQL masih kosong. Cadangan lama dapat berisi data simulasi, jadi tinjau sumber data sebelum menyimpannya.</p>
    <div className="ea-actions">
      {legacy && <>
        <button type="button" onClick={() => { setSelected(legacy); setError(''); }}>Tinjau draf browser</button>
      </>}
      <label>Pilih file cadangan JSON<input type="file" accept=".json,application/json" onChange={async event => {
        const file = event.currentTarget.files?.[0];
        setSelected(null);
        setError('');
        if (!file) return;
        try { setSelected(readWorkspaceArchive(await file.text())); }
        catch { setError('File cadangan EA tidak dapat dibaca.'); }
      }} /></label>
    </div>
    {error && <p role="alert">{error}</p>}
    {selected && <div className="ea-actions">
      <p>{selected.plans.length} sasaran · {selected.kpis.length} KPI · {selected.activities.length} aktivitas · {Object.keys(selected.projectWorkspaces ?? {}).length} ruang proyek</p>
      <button type="button" className="ea-primary" onClick={() => onImport(selected)}>Simpan hasil impor ke PostgreSQL</button>
    </div>}
  </details>;
}
