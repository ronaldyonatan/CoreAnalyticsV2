import { compileGraph } from './graphPreview.ts';
import type { GraphNode, GraphEdge } from './graphPreview.ts';

export type SavedNode = GraphNode & { type: 'pipeline'; position: { x: number; y: number } };
export type SavedEdge = GraphEdge & { id: string };
export type PipelineDocument = { nodes: SavedNode[]; edges: SavedEdge[]; graph: ReturnType<typeof compileGraph>['body'] | null };
const dataKeys = new Set('label datasetId fixedColumns fixedRows columns renames rules filterExpression outputName utilityConfig calculations textRules textColumns textOutput textDelimiter textRemove textKeepExtra splitNames formulas filterOp filterColumn filterValue fileSource destination'.split(' '));
const native = new Set('filter select combine replace split string format calculate date formula query constant duplicate alter schema json limit series meta_select order mapper deduplicate expression_filter group window pivot unpivot append join split_join split_filter'.split(' '));

export function pipelineDocument(nodes: (GraphNode & { position: { x: number; y: number } })[], edges: SavedEdge[], columns: Record<string, string[]> = {}): PipelineDocument {
  const cleanNodes: SavedNode[] = nodes.map(n => ({ id:n.id, type:'pipeline', position:{x:n.position.x,y:n.position.y}, data:Object.fromEntries(Object.entries(n.data).filter(([key]) => dataKeys.has(key))) as GraphNode['data'] }));
  const cleanEdges = edges.map(e => ({ id:e.id,source:e.source,target:e.target,...(e.sourceHandle == null ? {} : {sourceHandle:e.sourceHandle}),...(e.targetHandle == null ? {} : {targetHandle:e.targetHandle}) }));
  let graph: PipelineDocument['graph'] = null;
  try { graph=compileGraph(cleanNodes,cleanEdges,columns).body; } catch { /* An incomplete draft can be saved. */ }
  return JSON.parse(JSON.stringify({ nodes:cleanNodes, edges:cleanEdges, graph }));
}
export function batchReadiness(document: PipelineDocument) {
  if (!document.graph) return 'Lengkapi konfigurasi dan hubungkan semua node ke output.';
  if (document.graph.nodes.some(n => n.steps.some(s => (typeof s.type !== 'string' || !native.has(s.type))))) return 'Alur ini memuat komponen yang baru mendukung preview. Batch untuk Script, Data Science, Performance, dan AI belum tersedia.';
  return '';
}
export function pipelineUuid(value:unknown):string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw Error('PIPELINE_UUID_TRANSPORT_REQUIRED');
  return value.toLowerCase();
}
import { nativePipelineRuntime, nativePipelineDirect } from './pipelineClient';
export { pipelineApi, nativePipelineRuntime } from './pipelineClient';

export function nativeBatchReadiness(document: PipelineDocument) {
  if (!nativePipelineRuntime || !document.graph) return '';
  if (document.graph.sources.some(source => source.kind !== 'fixed' && !(nativePipelineDirect && (source.kind === 'dataset' || source.kind === 'file'))) || (!nativePipelineDirect && document.graph.outputs.some(output => 'destination' in output)))
    return nativePipelineDirect ? 'Gunakan Fixed Input atau dataset native yang didukung.' : 'Pipeline native saat ini mendukung Fixed Input tanpa tujuan eksternal.';
  return '';
}
export function pipelineMessage(error: unknown) {
  const code=error instanceof Error ? error.message : 'PIPELINE_METADATA_UNAVAILABLE';
  if (code==='PIPELINE_UUID_TRANSPORT_REQUIRED') return 'Format ID pipeline perlu diperbarui. Jalankan skrip SQL 010, lalu buka kembali pipeline dari daftar. Pipeline yang sudah tersimpan tetap ada.';
  if (code==='PIPELINE_ENDPOINT_NOT_FOUND') return 'Pipeline tidak dapat dibuka melalui alamat ini. Buka kembali dari daftar pipeline.';
  if (code==='PIPELINE_RESPONSE_INVALID') return 'Respons layanan pipeline tidak valid. Coba lagi.';
  if (/SCHEMA_REQUIRED|METADATA_UNAVAILABLE/.test(code)) return 'Penyimpanan pipeline belum terhubung. Konfigurasi layanan metadata perlu diaktifkan; preview tetap tersedia.';
  if (code==='PIPELINE_NATIVE_SOURCE_UNAVAILABLE') return 'Trial native mendukung Fixed Input tanpa tujuan eksternal.';
  if (code==='PIPELINE_DRAFT_ONLY') return 'Penyimpanan native saat ini mendukung draft yang graph-nya belum lengkap.';
  if (code==='PIPELINE_LEGACY_TRIAL_READ_ONLY') return 'Pipeline lama dapat dilihat; perubahan dan eksekusinya belum tersedia dalam mode native percobaan.';
  if (code==='PIPELINE_NATIVE_RUNTIME_UNAVAILABLE') return 'Eksekusi pipeline native belum tersedia.';
  if (code==='PIPELINE_ARCHIVED') return 'Pipeline ini diarsipkan. Pulihkan dari Arsip untuk mengedit atau menjalankannya.';
  if (code==='PIPELINE_ARCHIVE_ACTIVE_RUN') return 'Tunggu hingga run selesai atau batalkan run sebelum mengarsipkan pipeline.';
  if (code==='PIPELINE_ARCHIVE_ACTIVE_SCHEDULE') return 'Jeda jadwal pipeline sebelum mengarsipkannya.';
  if (code==='PIPELINE_VERSION_CONFLICT') return 'Pipeline sudah diperbarui. Muat versi terbaru atau simpan sebagai pipeline baru.';
  return code;
}
