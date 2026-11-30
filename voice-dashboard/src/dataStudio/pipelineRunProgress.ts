import { useEffect, useState } from 'react';

type NodeProgress = { phase: 'READING' | 'PROCESSING' | 'WRITING' | 'COMPLETE'; rows: Record<string, number> };
type Progress = Record<string, NodeProgress>;
const emptyProgress: Progress = {};
const number = new Intl.NumberFormat('id-ID');
export const flowRowLabel = (rows: number) => `${number.format(rows)} baris`;
export const flowPhaseLabels = { READING: 'Membaca', PROCESSING: 'Memproses', WRITING: 'Menulis', COMPLETE: 'Selesai' };

export function usePipelineRunProgress(runId: string, status: string): Progress {
  const [snapshot, setSnapshot] = useState<{ runId: string; progress: Progress }>();
  useEffect(() => {
    if (!runId || !status || status === 'UNAVAILABLE') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(`/voice-api/api/studio/native-pipeline-drafts/jobs/${encodeURIComponent(runId)}?progress=1`, {
          credentials: 'include', cache: 'no-store', signal: controller.signal,
        });
        const result = await response.json();
        if (!controller.signal.aborted) {
          setSnapshot({ runId, progress: response.ok && result.success && result.data?.progress || emptyProgress });
        }
      } catch {
        if (!controller.signal.aborted) setSnapshot({ runId, progress: emptyProgress });
      } finally {
        if (!controller.signal.aborted && (status === 'QUEUED' || status === 'RUNNING')) {
          timer = setTimeout(() => void refresh(), 1500);
        }
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [runId, status]);
  return status !== 'UNAVAILABLE' && snapshot?.runId === runId ? snapshot.progress : emptyProgress;
}
