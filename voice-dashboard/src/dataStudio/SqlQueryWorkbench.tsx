import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { autocompletion, completionKeymap, acceptCompletion, startCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { HighlightStyle, syntaxHighlighting, syntaxTree, indentOnInput, bracketMatching } from '@codemirror/language';
import { MSSQL, PostgreSQL, sql } from '@codemirror/lang-sql';
import { tags } from '@lezer/highlight';
import { UniverseDatabaseSourceIcon } from '../design-system/components/universe/UniverseDatabaseMark';
import { qualifierAtCursor, relationForQualifier, type SqlRelation } from './sqlCompletionScope';
import './sql-query-workbench.css';

type Source = { schema: string; name: string; type: string };
type Preview = { columns: string[]; rows: unknown[][]; has_more: boolean };
type ColumnSuggestion = { schema: string; table: string; name: string };
type SearchColumns = (prefix: string, signal: AbortSignal, relation?: SqlRelation) => Promise<ColumnSuggestion[]>;

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--core-primary-strong)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--folder-caution)' },
  { tag: tags.number, color: 'var(--core-purple-text, var(--core-primary))' },
  { tag: [tags.lineComment, tags.blockComment], color: 'var(--core-text-muted)', fontStyle: 'italic' },
  { tag: tags.operator, color: 'var(--core-text-secondary)' },
  { tag: [tags.function(tags.variableName), tags.standard(tags.name)], color: 'var(--folder-ok)' },
]);

export function SqlEditor({ value, onChange, onRun, sources, sourceColumns, columns, searchColumns, connectionType, autofocus, onReady, maxLength = 32000, ariaLabel = 'SQL query' }: {
  value: string; onChange: (value: string) => void; onRun: () => void;
  sources: Source[]; sourceColumns: Record<string, string[]>; columns: string[]; searchColumns: SearchColumns; connectionType: string; autofocus: boolean; onReady: (view: EditorView | null) => void; maxLength?: number; ariaLabel?: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange); changed.current = onChange;
  const run = useRef(onRun); run.current = onRun;
  const language = useMemo(() => new Compartment(), []);
  const resultCompletion = useMemo(() => new Compartment(), []);

  useEffect(() => {
    if (!element.current) return;
    const instance = new EditorView({
      parent: element.current,
      state: EditorState.create({ doc: value, extensions: [
        lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(), drawSelection(),
        indentOnInput(), bracketMatching(), syntaxHighlighting(highlight),
        language.of(sql({ dialect: MSSQL })), resultCompletion.of(autocompletion({ activateOnTypingDelay: 300 })),
        EditorState.transactionFilter.of(transaction => transaction.newDoc.length <= maxLength ? transaction : []),
        keymap.of([{ key: 'Mod-Enter', run: () => { run.current(); return true; } },
          { key: 'Alt-Space', run: startCompletion },
          { key: 'Tab', run: view => acceptCompletion(view) || indentWithTab.run!(view), shift: indentWithTab.shift },
          ...completionKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel, 'spellcheck': 'false' }),
        EditorView.updateListener.of(update => { if (update.docChanged) changed.current(update.state.doc.toString()); }),
      ] }),
    });
    view.current = instance;
    onReady(instance);
    if (autofocus) instance.focus();
    return () => { onReady(null); view.current = null; instance.destroy(); };
    // The document is controlled separately; changing it must not recreate the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const instance = view.current;
    if (instance && instance.state.doc.toString() !== value) {
      instance.dispatch({ changes: { from: 0, to: instance.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const postgres = ['postgres', 'postgresql'].includes(connectionType.toLowerCase());
    const quoteIdentifier = (name: string) => /^[a-z_][a-z0-9_$]*$/.test(name) ? name
      : postgres ? `"${name.replace(/"/g, '""')}"` : `[${name.replace(/]/g, ']]')}]`;
    const schema: Record<string, Record<string, string[]>> = Object.create(null);
    for (const source of sources) (schema[source.schema] ??= Object.create(null))[source.name] = sourceColumns[`${source.schema.toLocaleLowerCase()}.${source.name.toLocaleLowerCase()}`] ?? [];
    const allColumns = [...new Set([...columns, ...Object.values(sourceColumns).flat()])];
    const completion = async (context: CompletionContext) => {
      const word = context.matchBefore(/[\p{L}\p{N}_$]+/u);
      for (let node = syntaxTree(context.state).resolveInner(context.pos, -1); node; node = node.parent!) {
        if (/string|comment/i.test(node.name)) return null;
      }
      const qualifier = qualifierAtCursor(context.state.sliceDoc(0, context.pos));
      if (!word && !context.explicit && !qualifier) return null;
      const relation = qualifier ? relationForQualifier(context.state.doc.toString(), qualifier) : null;
      // Never show another table's columns when an alias cannot be resolved.
      if (qualifier && !relation) return {from: word?.from ?? context.pos, options: []};
      const prefix = word?.text ?? '';
      const controller = new AbortController();
      context.addEventListener('abort', () => controller.abort(), { onDocChange: true });
      try {
        const items = (relation || context.explicit || prefix.length >= 2) ? await searchColumns(prefix, controller.signal, relation ?? undefined) : [];
        if (context.aborted) return null;
        const options = items.map(item => ({
          label: item.name, type: 'property', detail: `${item.schema}.${item.table}`,
          apply: quoteIdentifier(item.name),
        }));
        if (!qualifier) {
          const seen = new Set(options.map(item => item.label.toLocaleLowerCase()));
          for (const column of allColumns) if (!seen.has(column.toLocaleLowerCase())) options.push({label: column, type: 'property', detail: 'kolom yang dimuat', apply: quoteIdentifier(column)});
          for (const source of sources) options.push({label: source.name, type: 'class', detail: source.schema, apply: quoteIdentifier(source.name)});
        }
        return { from: word?.from ?? context.pos, options };
      } catch { return null; }
    };
    view.current?.dispatch({ effects: [
      language.reconfigure(sql({ dialect: postgres ? PostgreSQL : MSSQL, schema, defaultSchema: postgres ? 'public' : 'dbo' })),
      resultCompletion.reconfigure(autocompletion({activateOnTypingDelay: 300, override: [completion]})),
    ] });
  }, [sources, sourceColumns, columns, searchColumns, connectionType, language, resultCompletion]);

  return <div ref={element} className="sql-workbench-code" />;
}

export default function SqlQueryWorkbench({ value, onChange, onRun, busy, preview, knownColumns, sourceColumns, sources, searchColumns, connectionType, error, usesConnectionCredentials, saveAvailable, nativeReadonlyTrial = false }: {
  value: string; onChange: (value: string) => void; onRun: () => void; busy: boolean;
  preview: Preview | null; knownColumns: string[]; sourceColumns: Record<string, string[]>; sources: Source[]; searchColumns: SearchColumns; connectionType: string; error: string; usesConnectionCredentials: boolean; saveAvailable: boolean; nativeReadonlyTrial?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const connector = connectionType.toLowerCase();
  const databaseLabel = ['postgres', 'postgresql'].includes(connector) ? 'PostgreSQL' : ['sqlserver', 'sql_server', 'mssql'].includes(connector) ? 'SQL Server' : 'SQL';
  const button = useRef<HTMLButtonElement>(null);
  const editor = useRef<EditorView | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const origin = useRef<DOMRect | null>(null);
  const animations = useRef<Animation[]>([]);
  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    const finish = () => { closing.current=false; setExpanded(false); requestAnimationFrame(() => button.current?.focus()); };
    const panel=dialog.current, backdrop=overlay.current, from=origin.current;
    if (!panel || !backdrop || !from || document.documentElement.dataset.performance==='static' || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const to=panel.getBoundingClientRect();
    if (!to.width || !to.height || !from.width || !from.height) { finish(); return; }
    closing.current=true;
    animations.current.forEach(item=>item.cancel());
    const end=`translate(${from.left-to.left}px, ${from.top-to.top}px) scale(${from.width/to.width}, ${from.height/to.height})`;
    const moving=panel.animate([{transformOrigin:'0 0',transform:'translate(0,0) scale(1)',opacity:1},{transformOrigin:'0 0',transform:end,opacity:.55}],{duration:320,easing:'cubic-bezier(.4,0,.78,.28)',fill:'both'});
    const dim=backdrop.animate([{backgroundColor:getComputedStyle(backdrop).backgroundColor},{backgroundColor:'transparent'}],{duration:320,easing:'cubic-bezier(.4,0,.78,.28)',fill:'both'});
    animations.current=[moving,dim];
    void moving.finished.then(finish,finish);
  };
  useLayoutEffect(()=>{
    if (!expanded || !dialog.current || !overlay.current || !origin.current || document.documentElement.dataset.performance==='static' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const panel=dialog.current, backdrop=overlay.current, from=origin.current, to=panel.getBoundingClientRect();
    if (!to.width || !to.height || !from.width || !from.height) return;
    const start=`translate(${from.left-to.left}px, ${from.top-to.top}px) scale(${from.width/to.width}, ${from.height/to.height})`;
    const timing:KeyframeAnimationOptions={duration:467,easing:'cubic-bezier(.22,.72,.2,1)'};
    const moving=panel.animate([{transformOrigin:'0 0',transform:start,opacity:.55},{transformOrigin:'0 0',transform:'translate(0,0) scale(1)',opacity:1}],timing);
    const dim=backdrop.animate([{backgroundColor:'transparent'},{backgroundColor:getComputedStyle(backdrop).backgroundColor}],timing);
    animations.current=[moving,dim];
    return ()=>{animations.current.forEach(item=>item.cancel());animations.current=[];};
  },[expanded]);
  useEffect(() => {
    if (!expanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [expanded]);

  const workbench = <div className={`sql-workbench${expanded ? ' is-expanded' : ''}`} ref={dialog}
    role={expanded ? 'dialog' : undefined} aria-modal={expanded ? true : undefined} aria-label={expanded ? 'SQL query editor' : undefined}
    onKeyDown={event => {
      if (!expanded || event.key !== 'Tab' || event.defaultPrevented) return;
      const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [contenteditable="true"], [tabindex="0"]') ?? []).filter(item => item.offsetParent !== null);
      if (!items.length) return;
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0].focus(); }
    }}>
    {expanded && <svg className="sql-workbench-cosmic" viewBox="0 0 700 410" fill="none" aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeWidth="1"><circle cx="480" cy="260" r="180"/><circle cx="480" cy="260" r="145"/><circle cx="480" cy="260" r="109"/><circle cx="480" cy="260" r="72"/>
        <path d="M130 390C175 262 267 208 401 218S610 153 676 28M70 410C145 280 252 246 391 250S573 195 700 92M216 410C236 335 294 300 380 304S530 295 656 169"/>
        <path d="M324 407l32-48 32 30 31-57 33 26 28-58 29 58 33-26 31 57 32-30 32 48M480 96l15 23-15 23-15-23zM260 256l13 18-13 18-13-18zM620 217l13 18-13 18-13-18z"/>
        <path d="M480 58v23m-11-12h22M265 100v16m-8-8h16M584 56v20m-10-10h20M180 315v18m-9-9h18"/>
        <path d="M246 332l50-58 60 16 56-65 65 32 72-53 65 28M296 274l-36-17m96 33 24-43m169-43 35-44" strokeDasharray="3 8"/>
      </g><g fill="currentColor"><circle cx="296" cy="274" r="3"/><circle cx="356" cy="290" r="3"/><circle cx="412" cy="225" r="3"/><circle cx="477" cy="257" r="3"/><circle cx="549" cy="204" r="3"/><circle cx="614" cy="232" r="3"/><circle cx="584" cy="160" r="2"/></g>
    </svg>}
    <div className="sql-workbench-toolbar"><div className="sql-workbench-title"><span className="sql-workbench-db-icon" aria-hidden="true"><UniverseDatabaseSourceIcon type={connectionType}/></span><div><strong>{databaseLabel} query</strong><small>Ctrl/Cmd + Enter untuk preview · Ctrl + Space untuk saran · Tab untuk melengkapi</small></div></div>
      <button type="button" className="datasets-action" onMouseDown={event => event.preventDefault()} onClick={() => { editor.current?.focus(); if (editor.current) startCompletion(editor.current); }}>✦ Saran SQL</button>
      <button type="button" ref={button} className="datasets-action" onClick={event => { if(expanded) close(); else {origin.current=event.currentTarget.getBoundingClientRect();setExpanded(true);} }}>{expanded ? '✕ Tutup editor' : '⛶ Perbesar editor'}</button></div>
    <SqlEditor key={expanded ? 'expanded' : 'inline'} value={value} onChange={onChange} onRun={onRun} sources={sources} sourceColumns={sourceColumns} columns={knownColumns} searchColumns={searchColumns} connectionType={connectionType} autofocus={expanded} onReady={instance => { editor.current = instance; }}/>
    {usesConnectionCredentials && <p className="sql-workbench-notice" role="note">{nativeReadonlyTrial ? <><strong>Gunakan akun baca-saja dengan izin SELECT.</strong> {saveAvailable
      ? 'Penyimpanan mendukung SELECT dan JOIN pada tabel dalam satu database. View, linked server dan fungsi tertentu belum didukung.'
      : 'Hanya preview. Admin belum mengaktifkan penyimpanan dataset SQL untuk koneksi ini.'}</> : <><strong>DEV: SQL berjalan dengan seluruh izin akun Connection.</strong> Preview dan ingest dapat mengubah atau menghapus data jika akun memiliki izin tersebut. Result set terakhir digunakan; pemisah GO belum didukung. {saveAvailable ? 'Saat dijalankan, worker mengeksekusi skrip sekali untuk setiap job.' : 'Penyimpanan dataset menunggu metadata dan gateway siap.'}</>}</p>}
    <div className="sql-workbench-run"><button type="button" className="datasets-action" disabled={!value.trim() || busy} onClick={onRun}>{busy ? 'Menjalankan preview…' : '▶ Uji query & preview'}</button><small>Saran kolom dicari dari database aktif setelah 2 karakter.</small></div>
    {error && <p className="sql-workbench-error" role="alert">{error}</p>}
    <div className="sql-workbench-results"><div className="sql-workbench-results-heading"><strong>Hasil preview</strong><span>{preview ? `${preview.rows.length} baris${preview.has_more ? ' · ada hasil lain' : ''}` : 'Jalankan query untuk melihat data'}</span></div>
      {preview && <div className="sql-workbench-table" role="region" aria-label="Grid hasil preview" tabIndex={0}><table><thead><tr><th scope="col">#</th>{preview.columns.map((column,index) => <th scope="col" key={`${index}-${column}`}>{column}</th>)}</tr></thead><tbody>{preview.rows.map((row,index) => <tr key={index}><th scope="row">{index + 1}</th>{row.map((cell,i) => <td key={i}>{cell === null ? <span className="sql-workbench-null">NULL</span> : String(cell)}</td>)}</tr>)}</tbody></table></div>}
    </div>
  </div>;
  if (!expanded) return workbench;
  return createPortal(<div ref={overlay} className="sql-workbench-overlay" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>{workbench}</div>, document.body);
}
