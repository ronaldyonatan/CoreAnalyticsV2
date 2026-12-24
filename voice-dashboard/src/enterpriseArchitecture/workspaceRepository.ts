import { inPtWorkspace } from '../marketing/organizationTransport';
import { workspaceUpload } from './taskDetails';
import { useEffect, useRef, useState } from 'react';
import { emptyWorkspace } from './model';
import type { State } from './model';
import { exampleProjectTasks } from './projectTimeline';
import { refreshCoraExampleNarrative } from './coraRkatExample';
import { refreshItPortfolioCover } from './itRkatPortfolio';

const endpoint = '/voice-api/api/enterprise-architecture';
const legacyKey = 'coreanalytics:enterprise-architecture:demo:v1';

class WorkspaceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code = '') {
    super('Enterprise Architecture request failed');
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(endpoint + path, { credentials: 'same-origin', cache: 'no-store', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: unknown } | null;
    throw new WorkspaceError(response.status, typeof body?.code === 'string' ? body.code : '');
  }
  return response.json() as Promise<T>;
}

export async function checkWorkspaceAccess(signal: AbortSignal) {
  const result = await request<{ success: boolean }>('/access', { signal });
  return result.success;
}

async function saveWorkspace(state: State, revision: number) {
  const token = document.cookie.split('; ').find(item => item.startsWith('core_csrf='))?.slice('core_csrf='.length);
  const upload = workspaceUpload(state, revision);
  const result = await request<{ revision: number }>('/workspace', {
    method: 'PUT',
    body: upload.body,
    headers: { ...upload.headers, 'X-CSRF-Token': token ? decodeURIComponent(token) : '' },
  });
  upload.confirm();
  return result;
}

type Status = 'loading' | 'ready' | 'saving' | 'unavailable' | 'failed' | 'conflict';

export function useEnterpriseWorkspace() {
  const [data, setData] = useState(emptyWorkspace);
  const [status, setStatus] = useState<Status>('loading');
  const [revision, setRevision] = useState(0);
  const [canEdit, setCanEdit] = useState(false);
  const [reload, setReload] = useState(0);
  const [errorCode, setErrorCode] = useState('');
  const confirmed = useRef<State | null>(null);
  const inflight = useRef(false);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    const controller = new AbortController();
    void request<{ state: State | null; revision: number; canEdit: boolean }>('/workspace', { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      const state = result.state ?? emptyWorkspace();
      confirmed.current = state;
      setData(state);
      setCanEdit(result.canEdit);
      setRevision(result.revision);
      setStatus('ready');
      setErrorCode('');
    }).catch(() => { if (!controller.signal.aborted) setStatus('unavailable'); });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    if (!canEdit || status !== 'ready' || confirmed.current === data || inflight.current) return;
    inflight.current = true;
    setStatus('saving');
    void saveWorkspace(data, revision).then(result => {
      inflight.current = false;
      confirmed.current = data;
      setRevision(result.revision);
      setStatus('ready');
      setErrorCode('');
    }).catch(error => {
      inflight.current = false;
      setErrorCode(error instanceof WorkspaceError ? (error.code || `HTTP ${error.status}`) : 'NETWORK_ERROR');
      setStatus(error instanceof WorkspaceError && error.status === 409 ? 'conflict' : 'failed');
    });
  }, [data, revision, canEdit, status]);

  const pending = confirmed.current !== null && confirmed.current !== data;
  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);

  return {
    data, setData, status, revision, pending, canEdit, errorCode,
    approveMeetingAction: async (projectId: string, meetingId: string, actionId: string) => {
      if (inflight.current || status !== 'ready' || confirmed.current !== dataRef.current) throw new Error('Tunggu sampai perubahan tersimpan, lalu coba lagi.');
      const before = dataRef.current;
      inflight.current = true;
      setStatus('saving');
      try {
        const token = document.cookie.split('; ').find(item => item.startsWith('core_csrf='))?.slice('core_csrf='.length);
        const result = await request<{ state: State; revision: number; taskId: string }>('/meeting-actions/approve', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token ? decodeURIComponent(token) : '' },
          body: JSON.stringify({ projectId, meetingId, actionId, revision }),
        });
        if (dataRef.current !== before) { setStatus('conflict'); throw new Error('Persetujuan tersimpan, tetapi ada perubahan lain. Muat ulang untuk melihat hasilnya.'); }
        confirmed.current = result.state;
        setData(result.state);
        setRevision(result.revision);
        setStatus('ready');
        return result.taskId;
      } catch (error) {
        if (dataRef.current === before) setStatus(error instanceof WorkspaceError && error.status === 409 ? 'conflict' : 'ready');
        throw error instanceof WorkspaceError ? new Error(error.status === 403 ? 'Hanya PIC yang ditunjuk dapat menyetujui tindak lanjut ini.' : 'Persetujuan gagal. Periksa koneksi dan coba lagi.') : error;
      } finally { inflight.current = false; }
    },
    retrySave: () => setStatus('ready'),
    reloadData: () => { setStatus('loading'); setReload(key => key + 1); },
  };
}

export function readWorkspaceArchive(raw: string): State {
  const value = JSON.parse(raw);
  if (!value || !['plans', 'kpis', 'activities', 'cascade', 'published'].every(key => Array.isArray(value[key]))) {
    throw new Error('File bukan cadangan Enterprise Architecture.');
  }
  for (const key of ['templates', 'templateDrafts', 'regular', 'manual', 'unitRows', 'projectTasks', 'projectWorkspaces']) {
    if (value[key] !== undefined && (!value[key] || typeof value[key] !== 'object' || Array.isArray(value[key]))) {
      throw new Error('Struktur cadangan Enterprise Architecture tidak valid.');
    }
  }
  const state = { ...emptyWorkspace(), ...value } as State;
  const activities = state.activities.map(activity => refreshItPortfolioCover(refreshCoraExampleNarrative(activity)));
  const projectTasks = { ...state.projectTasks };
  for (const activity of activities) {
    if (projectTasks[activity.id] === undefined) {
      const tasks = exampleProjectTasks(activity);
      if (tasks.length) projectTasks[activity.id] = tasks;
    }
  }
  return { ...state, activities, projectTasks };
}

export function readLegacyWorkspace() {
  try {
    if (inPtWorkspace()) return null;
    const raw = localStorage.getItem(legacyKey);
    return raw ? readWorkspaceArchive(raw) : null;
  } catch { return null; }
}

export function downloadWorkspace(data: State) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'coreanalytics-ea.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
