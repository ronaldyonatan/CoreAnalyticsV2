import { useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import './activity-narrative-layouts.css';

import { blockOffset, inlineImage, legacyHtml, maxInlineImageLength, maxInlineImageTotal, narrativeSlides, positionBlock, safeHtml } from './activityNarrative';

const components = [
  { label: 'Kotak teks', icon: 'T', markup: '<p data-text-box data-width="280" data-height="64" style="width:280px;max-width:100%;min-height:64px">Teks slide</p>' },
  { label: 'Sampul', icon: '▣', markup: '<div data-layout="title"><h2>Judul slide</h2><p><br></p></div>' },
  { label: 'Dua kolom', icon: '▥', markup: '<div data-layout="columns"><div><p><br></p></div><div><p><br></p></div></div>' },
  { label: 'Metrik', icon: '▤', markup: '<div data-layout="metrics"><div><h3>Indikator</h3><p><br></p></div><div><h3>Target</h3><p><br></p></div><div><h3>Periode</h3><p><br></p></div></div>' },
  { label: 'Sorotan', icon: '◇', markup: '<div data-layout="callout"><p><br></p></div>' },
  { label: 'Tabel', icon: '▦', markup: '<table><tbody><tr><th><br></th><th><br></th></tr><tr><td><br></td><td><br></td></tr></tbody></table>' },
];
type AlignmentBox = { left: number; top: number; width: number; height: number };
const snapDistance = 12;

function snapAxis(start: number, size: number, min: number, max: number, targets: number[]) {
  const position = Math.max(min, Math.min(start, max - size));
  let nearest = snapDistance;
  let snapped = position;
  let guide: number | undefined;
  for (const target of targets) {
    for (const offset of [0, size / 2, size]) {
      const aligned = target - offset;
      const distance = Math.abs(aligned - position);
      if (distance > nearest || aligned < min || aligned + size > max) continue;
      nearest = distance;
      snapped = aligned;
      guide = target;
    }
  }
  return { position: snapped, guide };
}

function alignBlock(field: HTMLElement, box: AlignmentBox, moving?: HTMLElement) {
  const bounds = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  const xTargets = [
    bounds.left + parseFloat(style.paddingLeft),
    bounds.left + bounds.width / 2,
    bounds.right - parseFloat(style.paddingRight),
  ];
  const yTargets = [
    bounds.top + parseFloat(style.paddingTop),
    bounds.top + bounds.height / 2,
    bounds.bottom - parseFloat(style.paddingBottom),
  ];
  const blocks = field.querySelectorAll<HTMLElement>(
    ':scope > :is(p, div, h2, h3, h4, ul, ol, blockquote, table, figure), img',
  );
  for (const candidate of blocks) {
    if (moving && (candidate.contains(moving) || moving.contains(candidate))) continue;
    if (!candidate.textContent?.trim() && !candidate.matches('[data-text-box],[data-width],[data-layout],table,img,figure')) continue;
    const rect = candidate.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    xTargets.push(rect.left, rect.left + rect.width / 2, rect.right);
    yTargets.push(rect.top, rect.top + rect.height / 2, rect.bottom);
  }
  const x = snapAxis(box.left, box.width, bounds.left, bounds.right, xTargets);
  const y = snapAxis(box.top, box.height, bounds.top, bounds.bottom, yTargets);
  return { left: x.position, top: y.position, vertical: x.guide, horizontal: y.guide };
}

function createComponent(component: typeof components[number]) {
  const template = document.createElement('template');
  template.innerHTML = component.markup;
  return template.content.firstElementChild as HTMLElement;
}

function sizeDroppedComponent(box: HTMLElement, field: HTMLElement) {
  const style = getComputedStyle(field);
  const availableWidth = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const width = Math.max(44, Math.min(box.hasAttribute('data-text-box') ? 280 : 520, Math.floor(availableWidth)));
  box.dataset.width = String(width);
  box.style.width = `${width}px`;
  box.style.maxWidth = '100%';
}

async function encodeClipboardImage(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'].includes(file.type) || file.size > 20_000_000) {
    throw new Error('Gunakan gambar raster hingga 20 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Gambar tidak dapat diproses.');
    for (const widthLimit of [1000, 720, 480]) {
      const scale = Math.min(1, widthLimit / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const src = canvas.toDataURL('image/webp', .82);
      if (inlineImage.test(src) && src.length <= maxInlineImageLength) return src;
    }
    throw new Error('Gambar terlalu besar untuk draf lokal.');
  } finally {
    bitmap.close();
  }
}

export function ActivityNarrativeEditor({ text, html, onChange, title = 'Dokumen aktivitas', editorLabel = 'Detailkan rencana Anda' }: { text: string; html?: string; onChange: (text: string, html: string) => void; title?: string; editorLabel?: string }) {
  const editor = useRef<HTMLDivElement>(null);
  const initial = useRef({ text, html });
  const selection = useRef<Range | null>(null);
  const releasePaletteListeners = useRef<(() => void) | null>(null);
  const skipPaletteClick = useRef(false);
  const [draggingComponent, setDraggingComponent] = useState(false);
  const [dropPreview, setDropPreview] = useState<(AlignmentBox & { index: number }) | null>(null);
  const [guides, setGuides] = useState<{ vertical?: number; horizontal: number; horizontalAligned: boolean } | null>(null);
  const canvasArea = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLElement | null>(null);
  const [frame, setFrame] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const blockDrag = useRef<{
    element: HTMLElement; id: number; action: 'move' | 'width' | 'height' | 'resize'; startX: number; startY: number;
    x: number; y: number; font: number; bounds: DOMRect; canvas: DOMRect;
  } | null>(null);
  const [imageStatus, setImageStatus] = useState('');
  const [mode, setMode] = useState<'visual' | 'source' | 'preview'>('visual');
  const [source, setSource] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const preview = mode === 'preview';
  const [slideIndex, setSlideIndex] = useState(0);
  const [linkOpen, setLinkOpen] = useState<'link' | 'image' | null>(null);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState('');
  useEffect(() => () => releasePaletteListeners.current?.(), []);
  useEffect(() => { if (editor.current) editor.current.innerHTML = initial.current.html ? safeHtml(initial.current.html) : legacyHtml(initial.current.text); }, []);
  const update = () => { if (editor.current) onChange(editor.current.innerText.replace(/\u00a0/g, ' ').trim(), safeHtml(editor.current.innerHTML)); };
  const command = (name: string, value?: string) => { editor.current?.focus(); document.execCommand(name, false, value); update(); };
  const paste = async (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const file = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
    if (!file) {
      const rich = event.clipboardData.getData('text/html');
      if (rich) command('insertHTML', safeHtml(rich));
      else command('insertText', event.clipboardData.getData('text/plain'));
      return;
    }
    const field = editor.current;
    const activeSelection = window.getSelection();
    const range = activeSelection?.rangeCount ? activeSelection.getRangeAt(0).cloneRange() : null;
    setImageStatus('Menyiapkan gambar…');
    try {
      const src = await encodeClipboardImage(file);
      if (!field?.isConnected || field.hidden) {
        setImageStatus('Kembali ke Visual dan tempel gambar lagi.');
        return;
      }
      const embedded = Array.from(field.querySelectorAll('img[src^="data:"]'));
      const size = embedded.reduce((total, image) => total + (image.getAttribute('src')?.length ?? 0), src.length);
      if (size > maxInlineImageTotal) throw new Error('Draf ini sudah mencapai batas gambar tempel. Hapus gambar atau gunakan URL gambar.');
      field.focus();
      if (range && field.contains(range.commonAncestorContainer)) {
        const current = window.getSelection();
        current?.removeAllRanges();
        current?.addRange(range);
      }
      command('insertHTML', `<img src="${src}" alt="Gambar aktivitas" draggable="false"><p><br></p>`);
      setImageStatus('Gambar ditempel. Seret gambar untuk mengatur posisinya.');
    } catch (error) {
      setImageStatus(error instanceof Error ? error.message : 'Gambar tidak bisa ditempel.');
    }
  };
  const refreshFrame = () => {
    const block = selected.current;
    const canvas = canvasArea.current;
    if (!block?.isConnected || !canvas) { setFrame(null); return; }
    const bounds = block.getBoundingClientRect();
    const origin = canvas.getBoundingClientRect();
    setFrame({ left: bounds.left - origin.left, top: bounds.top - origin.top, width: bounds.width, height: bounds.height });
  };
  const pickBlock = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return null;
    const block = target.closest<HTMLElement>('img,[data-layout],table,h2,h3,h4,p,ul,ol,blockquote');
    if (block && editor.current?.contains(block)) return block;
    if (target.parentElement === editor.current && target.tagName === 'DIV') return target;
    return null;
  };
  const showGuides = ({ top, vertical, horizontal }: { top: number; vertical?: number; horizontal?: number }, height: number) => {
    const canvas = canvasArea.current?.getBoundingClientRect();
    if (!canvas) return;
    setGuides({
      vertical: vertical === undefined ? undefined : vertical - canvas.left,
      horizontal: (horizontal ?? top + height / 2) - canvas.top,
      horizontalAligned: horizontal !== undefined,
    });
  };
  const startBlockAction = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !(event.target instanceof HTMLElement)) return;
    const action = event.target.closest<HTMLElement>('[data-block-action]')?.dataset.blockAction;
    const block = action ? selected.current : pickBlock(event.target);
    selected.current = block;
    refreshFrame();
    if (!block || (!action && block.tagName !== 'IMG') || !editor.current) return;
    const bounds = block.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    blockDrag.current = {
      element: block, id: event.pointerId,
      action: action === 'width' || action === 'height' || action === 'resize' ? action : 'move',
      startX: event.clientX, startY: event.clientY, x: blockOffset(block, 'x'), y: blockOffset(block, 'y'),
      font: Number.parseFloat(getComputedStyle(block).fontSize), bounds, canvas: editor.current.getBoundingClientRect(),
    };
  };
  const moveBlock = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = blockDrag.current;
    if (!drag || drag.id !== event.pointerId) return;
    const { element, bounds, canvas } = drag;
    if (drag.action === 'resize' || drag.action === 'width') {
      const width = Math.min(2000, Math.max(44, Math.min(canvas.right - bounds.left, Math.round(bounds.width + event.clientX - drag.startX))));
      element.dataset.width = String(width);
      element.style.width = `${width}px`;
      element.style.maxWidth = '100%';
      if (element.tagName !== 'IMG' && drag.action === 'resize') {
        const font = Math.max(12, Math.min(72, Math.round(drag.font * width / bounds.width)));
        element.dataset.blockFont = String(font);
        element.style.fontSize = `${font}px`;
      }
    }
    if (drag.action === 'height' || (drag.action === 'resize' && element.tagName !== 'IMG')) {
      const height = Math.max(28, Math.min(1500, Math.round(bounds.height + event.clientY - drag.startY)));
      element.dataset.height = String(height);
      if (element.tagName === 'IMG') {
        element.dataset.width = String(Math.min(2000, Math.max(44, Math.round(bounds.width))));
        element.style.width = `${element.dataset.width}px`;
        element.style.height = `${height}px`;
      } else {
        element.style.minHeight = `${height}px`;
      }
    }
    if (drag.action === 'move' && editor.current) {
      const aligned = alignBlock(editor.current, {
        left: bounds.left + event.clientX - drag.startX,
        top: bounds.top + event.clientY - drag.startY,
        width: bounds.width,
        height: bounds.height,
      }, element);
      positionBlock(element, drag.x + (aligned.left - bounds.left) * 100 / bounds.width, drag.y + (aligned.top - bounds.top) * 100 / bounds.height);
      showGuides(aligned, bounds.height);
    }
    refreshFrame();
  };
  const finishBlockAction = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (blockDrag.current?.id !== event.pointerId) return;
    blockDrag.current = null;
    setGuides(null);
    update();
  };
  const dropPosition = (point: { x: number; y: number }) => {
    const field = editor.current;
    const canvas = canvasArea.current;
    const target = document.elementFromPoint(point.x, point.y);
    if (!field || !canvas || !target || !canvas.contains(target)) return null;
    const bounds = field.getBoundingClientRect();
    if (point.x < bounds.left || point.x > bounds.right || point.y < bounds.top || point.y > bounds.bottom) return null;
    return bounds;
  };
  const insertComponent = (
    component: typeof components[number], point?: { x: number; y: number }, placement?: { left: number; top: number },
  ) => {
    const field = editor.current;
    if (!field) return;
    const current = window.getSelection();
    const caret = point ? document.caretPositionFromPoint?.(point.x, point.y) : null;
    const fallback = point && !caret ? document.caretRangeFromPoint?.(point.x, point.y) : null;
    let adjacent = point ? caret?.offsetNode ?? fallback?.startContainer : current?.focusNode;
    while (adjacent && adjacent !== field && adjacent.parentNode !== field) adjacent = adjacent.parentNode;
    const box = createComponent(component);
    if (point) sizeDroppedComponent(box, field);
    const following = adjacent?.parentNode === field ? adjacent.nextSibling : null;
    field.insertBefore(box, following);
    if (!following) {
      const paragraph = document.createElement('p');
      paragraph.append(document.createElement('br'));
      field.append(paragraph);
    }
    field.focus({ preventScroll: true });
    if (point) {
      const bounds = box.getBoundingClientRect();
      const aligned = placement ?? alignBlock(field, { left: point.x, top: point.y, width: bounds.width, height: bounds.height }, box);
      if (bounds.width && bounds.height) {
        positionBlock(box, (aligned.left - bounds.left) * 100 / bounds.width, (aligned.top - bounds.top) * 100 / bounds.height);
      }
    } else {
      box.scrollIntoView({ block: 'nearest' });
    }
    selected.current = box;
    const range = document.createRange();
    range.selectNodeContents(box);
    if (!box.hasAttribute('data-text-box')) range.collapse(true);
    current?.removeAllRanges();
    current?.addRange(range);
    update();
    refreshFrame();
  };
  const startPaletteDrag = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    releasePaletteListeners.current?.();
    skipPaletteClick.current = false;
    const drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    let size: { width: number; height: number } | undefined;

    const move = (pointer: PointerEvent) => {
      if (drag.id !== pointer.pointerId) return;
      const point = { x: pointer.clientX, y: pointer.clientY };
      if (!drag.moved) {
        if (Math.hypot(point.x - drag.x, point.y - drag.y) < 6) return;
        drag.moved = true;
        setDraggingComponent(true);
      }
      const field = editor.current;
      const canvas = canvasArea.current?.getBoundingClientRect();
      if (!field || !canvas || !dropPosition(point)) {
        setDropPreview(null);
        setGuides(null);
        return;
      }
      if (!size) {
        const sample = createComponent(components[index]);
        sizeDroppedComponent(sample, field);
        sample.style.position = 'absolute';
        sample.style.visibility = 'hidden';
        field.append(sample);
        const { width, height } = sample.getBoundingClientRect();
        size = { width, height };
        sample.remove();
      }
      const aligned = alignBlock(field, { left: point.x, top: point.y, ...size });
      setDropPreview({ index, left: aligned.left - canvas.left, top: aligned.top - canvas.top, ...size });
      showGuides(aligned, size.height);
    };
    const reset = () => {
      releasePaletteListeners.current?.();
      skipPaletteClick.current = drag.moved;
      setDraggingComponent(false);
      setDropPreview(null);
      setGuides(null);
    };
    const finish = (pointer: PointerEvent) => {
      if (drag.id !== pointer.pointerId) return;
      reset();
      const point = { x: pointer.clientX, y: pointer.clientY };
      const field = editor.current;
      if (drag.moved && field && dropPosition(point)) {
        const placement = size && alignBlock(field, { left: point.x, top: point.y, ...size });
        insertComponent(components[index], point, placement);
      }
    };
    const cancel = (pointer: PointerEvent) => { if (drag.id === pointer.pointerId) reset(); };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', reset);
    releasePaletteListeners.current = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', reset);
      releasePaletteListeners.current = null;
    };
  };
  const startLink = (kind: 'link' | 'image') => {
    const current = window.getSelection();
    selection.current = current?.rangeCount && editor.current?.contains(current.anchorNode)
      ? current.getRangeAt(0).cloneRange() : null;
    setLink('');
    setLinkError('');
    setLinkOpen(kind);
  };
  const insertLink = () => {
    try {
      const url = new URL(link);
      if (!['http:', 'https:'].includes(url.protocol) || (linkOpen === 'image' && url.protocol !== 'https:')) throw new Error();
      editor.current?.focus();
      const range = selection.current;
      if (range && editor.current?.contains(range.commonAncestorContainer)) {
        const current = window.getSelection();
        current?.removeAllRanges();
        current?.addRange(range);
      }
      if (linkOpen === 'image') {
        const image = document.createElement('img');
        image.alt = 'Ilustrasi aktivitas';
        image.referrerPolicy = 'no-referrer';
        image.src = url.href;
        command('insertHTML', `<figure>${image.outerHTML}<figcaption>Keterangan gambar</figcaption></figure><p><br></p>`);
      } else {
        command(range && !range.collapsed ? 'createLink' : 'insertText', url.href);
      }
      setLinkOpen(null);
    } catch {
      setLinkError(linkOpen === 'image' ? 'Gunakan URL gambar yang dimulai dengan https://.' : 'Gunakan alamat https:// atau http://.');
    }
  };
  const changeMode = (next: typeof mode) => {
    if (next === mode) return;
    if (next === 'source') setSource(safeHtml(editor.current?.innerHTML ?? ''));
    if (next === 'preview') setSlideIndex(0);
    setLinkOpen(null);
    selected.current = null;
    setFrame(null);
    setGuides(null);
    setMode(next);
  };
  const editSource = (value: string) => {
    setSource(value);
    if (!editor.current) return;
    editor.current.innerHTML = safeHtml(value);
    update();
  };
  const slides = preview ? narrativeSlides(safeHtml(html || legacyHtml(text))) : [];
  const groups: { label: string; content: ReactNode; command: string; value?: string }[][] = [
    [{ label: 'Undo', content: '↶', command: 'undo' }, { label: 'Redo', content: '↷', command: 'redo' }],
    [{ label: 'Judul besar', content: 'H1', command: 'formatBlock', value: 'h2' }, { label: 'Judul', content: 'H2', command: 'formatBlock', value: 'h3' }, { label: 'Paragraf', content: 'Teks', command: 'formatBlock', value: 'p' }],
    [{ label: 'Tebal', content: <strong>B</strong>, command: 'bold' }, { label: 'Miring', content: <em>I</em>, command: 'italic' }, { label: 'Garis bawah', content: <u>U</u>, command: 'underline' }, { label: 'Coret', content: <s>S</s>, command: 'strikeThrough' }],
    [{ label: 'Rata kiri', content: '☰', command: 'justifyLeft' }, { label: 'Rata tengah', content: '≡', command: 'justifyCenter' }, { label: 'Rata kanan', content: '☷', command: 'justifyRight' }, { label: 'Rata kiri-kanan', content: '▤', command: 'justifyFull' }],
    [{ label: 'Daftar berpoin', content: '• Daftar', command: 'insertUnorderedList' }, { label: 'Daftar bernomor', content: '1. Daftar', command: 'insertOrderedList' }, { label: 'Kutipan', content: '❝', command: 'formatBlock', value: 'blockquote' }],
    [{ label: 'Kurangi inden', content: '⇤', command: 'outdent' }, { label: 'Tambah inden', content: '⇥', command: 'indent' }, { label: 'Superskrip', content: 'X²', command: 'superscript' }, { label: 'Subskrip', content: 'X₂', command: 'subscript' }, { label: 'Stabilo', content: 'Stabilo', command: 'hiliteColor', value: '#643d24' }],
    [{ label: 'Teks kecil', content: 'A−', command: 'fontSize', value: '2' }, { label: 'Teks normal', content: 'A', command: 'fontSize', value: '3' }, { label: 'Teks besar', content: 'A+', command: 'fontSize', value: '5' }],
  ];
  return <div className="ea-qa-rich ea-narrative-workspace" data-expanded={fullscreen || undefined} onKeyDown={event => {
    if (fullscreen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setFullscreen(false);
    }
  }}>
    <div className="ea-narrative-bar">
      <strong>{title}</strong>
      <div className="ea-narrative-mode">
        <button type="button" aria-pressed={mode === 'visual'} onClick={() => changeMode('visual')}>Visual</button>
        <button type="button" aria-pressed={mode === 'source'} onClick={() => changeMode('source')}>Kode HTML</button>
        <button type="button" aria-pressed={preview} onClick={() => changeMode('preview')}>Pratinjau slide</button>
        <button type="button" aria-pressed={fullscreen} onClick={() => { setFrame(null); setFullscreen(value => !value); }}>{fullscreen ? 'Keluar layar penuh' : '⛶ Layar penuh'}</button>
      </div>
    </div>
    {mode === 'visual' && <><div className="ea-qa-rich-toolbar" role="toolbar" aria-label="Format detail rencana">{groups.map((group, index) => <div className="ea-narrative-tools" key={index}>{group.map(button => <button key={button.label} type="button" aria-label={button.label} title={button.label} onMouseDown={event => event.preventDefault()} onClick={() => command(button.command, button.value)}>{button.content}</button>)}</div>)}
      <div className="ea-narrative-tools ea-narrative-colors" aria-label="Warna teks">{[['#ffffff','Putih'],['#00c4d8','Cyan'],['#81b6ff','Biru'],['#c1a4ff','Ungu'],['#f4cb7e','Emas']].map(([color, label]) => <button key={color} type="button" aria-label={`Warna ${label}`} title={`Warna ${label}`} onMouseDown={event => event.preventDefault()} onClick={() => command('foreColor', color)}><span style={{ backgroundColor: color }} /></button>)}</div>
      <div className="ea-narrative-tools"><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => startLink('link')}>↗ Tautan</button><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => command('removeFormat')}>Hapus format</button></div>
      <div className="ea-narrative-tools">
        <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => startLink('image')}>＋ URL gambar</button>
        <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => command('insertHorizontalRule')}>― Pemisah</button>
        <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => command('insertHTML', '<hr data-slide-break><p><br></p>')}>＋ Slide baru</button>
      </div>
    </div>{linkOpen && <div className="ea-narrative-link"><label>{linkOpen === 'image' ? 'URL gambar HTTPS' : 'Alamat tautan'}<input type="url" value={link} onChange={event => setLink(event.target.value)} /></label><button type="button" onClick={insertLink}>Tambahkan</button><button type="button" onClick={() => setLinkOpen(null)}>Batal</button>{linkError && <span role="alert">{linkError}</span>}</div>}</>}
    {mode === 'visual' && <>
      <div className="ea-narrative-palette" role="group" aria-label="Komponen kanvas">
        <strong>Komponen</strong>
        {components.map((component, index) => <button key={component.label} type="button"
          onPointerDown={event => startPaletteDrag(event, index)}
          onClick={event => {
            if (event.detail === 0 || !skipPaletteClick.current) insertComponent(component);
            skipPaletteClick.current = false;
          }}>
          <span aria-hidden="true">{component.icon}</span> {component.label}
        </button>)}
      </div>
      <div className="ea-narrative-image-hint" role="status">
        {imageStatus || 'Seret komponen ke kanvas. Gunakan pegangan ✥ untuk memindahkan blok. Garis kuning menandai posisi sejajar.'}
      </div>
    </>}
    <div ref={canvasArea} className="ea-narrative-canvas" data-drop-ready={draggingComponent || undefined} hidden={mode !== 'visual'}
      onPointerDown={startBlockAction} onPointerMove={moveBlock} onPointerUp={finishBlockAction} onLostPointerCapture={finishBlockAction}>
      <div id="qa-detail" ref={editor} className="ea-narrative-editor" contentEditable role="textbox"
        aria-label={editorLabel} aria-multiline="true" data-empty={!text.trim()} hidden={mode !== 'visual'}
        suppressContentEditableWarning onInput={() => { update(); refreshFrame(); }} onPaste={paste}
        onDrop={event => event.preventDefault()} />
      {guides && <>
        <div aria-hidden="true" className="ea-narrative-guide" data-axis="vertical"
          data-aligned={guides.vertical !== undefined || undefined} style={{ left: guides.vertical ?? '50%' }} />
        <div aria-hidden="true" className="ea-narrative-guide" data-axis="horizontal"
          data-aligned={guides.horizontalAligned || undefined} style={{ top: guides.horizontal }} />
      </>}
      {dropPreview && <div aria-hidden="true" className="ea-narrative-drop-preview"
        style={{ left: dropPreview.left, top: dropPreview.top, width: dropPreview.width, height: dropPreview.height }}>
        {components[dropPreview.index].label}
      </div>}
      {frame && <div className="ea-narrative-block-frame" style={frame}>
        <button type="button" data-block-action="move" aria-label="Pindah blok" title="Pindah blok">✥</button>
        <button type="button" data-block-action="width" aria-label="Atur lebar blok" title="Atur lebar blok">↔</button>
        <button type="button" data-block-action="height" aria-label="Atur tinggi blok" title="Atur tinggi blok">↕</button>
        <button type="button" data-block-action="resize" aria-label="Ubah ukuran blok" title="Ubah ukuran blok">↘</button>
      </div>}
    </div>
    {mode === 'source' && <div className="ea-narrative-source">
      <label htmlFor="qa-narrative-source">HTML narasi</label>
      <textarea id="qa-narrative-source" spellCheck={false} value={source} onChange={event => editSource(event.target.value)} />
      <small>Gunakan <code>&lt;hr data-slide-break&gt;</code> untuk memisahkan slide. Script, event handler dan elemen aktif tidak disimpan atau dijalankan; hanya format yang didukung yang disimpan.</small>
    </div>}
    {preview && <div className="ea-narrative-preview">
      {text || html?.includes('<img') ? <>
        {slides.length > 1 && <nav className="ea-narrative-filmstrip" aria-label="Daftar slide">
          {slides.map((_, index) => <button type="button" key={index} aria-current={index === slideIndex ? 'page' : undefined} onClick={() => setSlideIndex(index)}>Slide {index + 1}</button>)}
        </nav>}
        <div className="ea-narrative-slide" aria-label={`Slide ${slideIndex + 1}`}>
          <div className="ea-narrative-document" dangerouslySetInnerHTML={{ __html: slides[slideIndex] ?? '' }} />
        </div>
        <nav className="ea-narrative-slide-nav" aria-label="Navigasi slide">
          <button type="button" disabled={slideIndex === 0} onClick={() => setSlideIndex(index => index - 1)}>← Sebelumnya</button>
          <span aria-live="polite">{slideIndex + 1} / {slides.length}</span>
          <button type="button" disabled={slideIndex >= slides.length - 1} onClick={() => setSlideIndex(index => index + 1)}>Berikutnya →</button>
        </nav>
      </> : <p>Belum ada narasi untuk ditampilkan.</p>}
    </div>}
  </div>;
}
