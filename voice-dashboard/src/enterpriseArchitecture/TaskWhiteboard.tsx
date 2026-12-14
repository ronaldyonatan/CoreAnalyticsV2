import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { ArrowUpRight, Circle, CornerDownRight, Diamond, Download, Hand, Keyboard, LocateFixed, Minus, MousePointer2, Plus, Scan, Pencil, Redo2, Square, StickyNote, Trash2, Type, Undo2 } from 'lucide-react';
import { BoxSelect, BringToFront, SendToBack, Layers2, Layers3, Group, Ungroup, Copy, Network, PlusCircle, AlignStartVertical, AlignStartHorizontal, AlignCenterVertical, AlignCenterHorizontal } from 'lucide-react';
import useSpotlightLanguage from '../onboarding/spotlightLanguage';
import { EaFolderHeader } from './EaFolderHeader';
import { useEaDialogMotion } from './useEaDialogMotion';
import type { Connection, Port, Sketch, Whiteboard } from './taskDetails';
import {
  bounds, canvas, clamp, constrainView, findConnection, fitView, height, isNode, labelHeight, labelPosition,
  lineLabel, maxZoom, minZoom, moveLineLabel, portPoint, ports, addTopic, alignSelection, duplicateSelection, extent, members, moveSelection, reorder, routeConnectors, tagNodes, viewBox, width, zoomAt,
} from './whiteboardGeometry';
import type { BoardView, Point } from './whiteboardGeometry';

const colors = ['#71d9fa', '#ffce73', '#83edbb', '#fa95b0', '#c4a1fa', '#f6f9ff'];
const canvasRect = { x: canvas.left, y: canvas.top, width: canvas.right - canvas.left, height: canvas.bottom - canvas.top };
type Tool = Sketch['kind'] | 'select' | 'pan';
type Gesture = Point & {
  index: number; original: Sketch; action: 'move' | 'create' | 'start' | 'end' | 'label';
};
type Route = NonNullable<Sketch['route']>;

function Arrow({ points }: { points: number[] }) {
  const [x1,y1,x,y] = points.slice(-4);
  const length = Math.hypot(x-x1, y-y1);
  const angle = Math.atan2(y-y1, x-x1) * 180 / Math.PI;
  const path = points.join(' ');
  return <>
    <polyline points={path} stroke="transparent" strokeWidth="15" vectorEffect="non-scaling-stroke" data-guide="" />
    <polyline points={path} />
    <path d="M-14 -7L0 0L-14 7" transform={`translate(${x} ${y}) rotate(${angle}) scale(${Math.min(1,length/16)})`} />
  </>;
}

function Ports({ node, snap }: { node: Sketch; snap: boolean }) {
  const box = bounds(node);
  return <g data-guide="" className="task-ports" data-snap={snap}>
    {ports.map(side => {
      const { x, y } = portPoint(box, side);
      return <g key={side} data-port={side} data-node={node.id}>
        <circle cx={x} cy={y} r="12" fill="transparent" />
        <circle cx={x} cy={y} r="5.5" strokeWidth="2" />
      </g>;
    })}
  </g>;
}

function Endpoints({ arrow }: { arrow: Sketch }) {
  return <g data-guide="" className="task-endpoints">
    {(['start','end'] as const).map(end => {
      const [x,y] = end === 'start' ? arrow.points : arrow.points.slice(-2);
      return <g key={end} data-end={end}>
        <circle cx={x} cy={y} r="13" fill="transparent" />
        <circle cx={x} cy={y} r="6" stroke="#e5f9ff" strokeWidth="2" fill={arrow[end] ? '#1aca9a' : '#0d1d30'} />
      </g>;
    })}
  </g>;
}

function NodeLabel({ shape, ink }: { shape: Sketch; ink: string }) {
  const { left, right, top, bottom } = bounds(shape);
  const scale = shape.kind === 'diamond' ? .54 : shape.kind === 'ellipse' ? .7 : .9;
  const w = (right-left)*scale, h = (bottom-top)*scale;
  const lines = [''];
  for (const word of shape.text.trim().split(/\s+/)) {
    const line = lines.at(-1)!;
    if (line && (line.length+word.length+1)*10 > w) lines.push(word);
    else lines[lines.length-1] = line ? line + ' ' + word : word;
  }
  const longest = Math.max(1,...lines.map(line => [...line].length));
  const size = Math.min(18, h/(lines.length*1.2), w/(longest*.62));
  return <text textAnchor="middle" dominantBaseline="central" fontSize={size}
    fontFamily="system-ui, sans-serif" fontWeight="600" fill={ink} stroke="none">
    {lines.map((line,i) => <tspan key={i} x={(left+right)/2}
      y={(top+bottom)/2+(i-(lines.length-1)/2)*size*1.2}>{line}</tspan>)}
  </text>;
}

// Draw captions above all objects so an offset caption can still be picked up.
function LineLabels({ shapes, selected, editing }: { shapes: Sketch[]; selected?: number; editing?: boolean }) {
  return shapes.map((shape, i) => {
    if (isNode(shape) || !shape.text.trim() || (editing && selected === i)) return null;
    const { x, y, w, h, lines, anchor } = lineLabel(shape);
    const ink = /^#[0-9a-f]{6}$/i.test(shape.color) ? shape.color : colors[0];
    return <g key={i} data-line-label={i} transform={`translate(${x} ${y})`}>
      {selected === i && shape.labelOffset && <line data-guide="" pointerEvents="none"
        x2={anchor.x-x} y2={anchor.y-y} stroke={ink} strokeOpacity=".65" strokeDasharray="4 4" />}
      <rect x={-w/2} y={-h/2} width={w} height={h} rx="6" fill="#0d1d30" stroke={ink} strokeOpacity=".32" />
      <text textAnchor="middle" dominantBaseline="central" fontFamily="ui-monospace, monospace"
        fontSize="16" fontWeight="600" fill={ink} pointerEvents="none">
        {lines.map((line, j) => <tspan key={j} x="0" y={(j-(lines.length-1)/2)*20}>{line}</tspan>)}
      </text>
    </g>;
  });
}

function Drawing({ shape, selected }: { shape: Sketch; selected: boolean }) {
  const { points: [x, y, endX, endY], text, color, kind } = shape;
  const left = Math.min(x, endX), top = Math.min(y, endY), w = Math.abs(endX - x), h = Math.abs(endY - y);
  const note = kind === 'note', isLabel = note || kind === 'text';
  const ink = /^#[0-9a-f]{6}$/i.test(color) ? color : colors[0];
  const lines = text.match(/.{1,20}/gu) || [];
  return <g stroke={ink} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" style={selected ? { filter: 'drop-shadow(0 0 5px #90dfff)' } : undefined}>
    {kind === 'pen' && <>
      <polyline points={shape.points.join(' ')} stroke="transparent" strokeWidth="15" vectorEffect="non-scaling-stroke" data-guide="" />
      <polyline points={shape.points.join(' ')} />
    </>}
    {kind === 'rect' && <rect x={left} y={top} width={w} height={h} rx="9" fill={ink} fillOpacity=".08" />}
    {kind === 'ellipse' && <ellipse cx={left + w/2} cy={top + h/2} rx={w/2} ry={h/2} fill={ink} fillOpacity=".08" />}
    {kind === 'diamond' && <polygon points={`${left+w/2},${top} ${left+w},${top+h/2} ${left+w/2},${top+h} ${left},${top+h/2}`} fill={ink} fillOpacity=".08" />}
    {isNode(shape) && !isLabel && text && <NodeLabel shape={shape} ink={ink} />}
    {kind === 'arrow' && <Arrow points={shape.points} />}
    {isLabel && <>
      <rect x={x} y={y} width={232} height={labelHeight(text, note)} rx="6" fill={note ? ink : 'transparent'} stroke={selected ? '#ffffff' : 'none'} strokeWidth="1" />
      <text stroke="none" fill={note ? '#102037' : ink} fontSize="17" fontFamily="ui-monospace, monospace">
        {lines.map((line, i) => <tspan key={i} x={x+12} y={y+27+i*24}>{line}</tspan>)}
      </text>
    </>}
  </g>;
}

export const BoardPreview = memo(function BoardPreview({ board }: { board: Whiteboard }) {
  return <svg viewBox={viewBox(fitView(board.shapes, true))} aria-hidden="true">
    <rect {...canvasRect} fill="#0d1d30" />
    {board.shapes.map((shape, i) => <Drawing key={i} shape={shape} selected={false} />)}
    <LineLabels shapes={board.shapes} />
  </svg>;
});

// Browser-reserved shortcuts require a user-initiated fullscreen session.
// Limit the lock to KeyW and leave an existing EA fullscreen session alone.
type KeyboardLock = { lock: (keys: string[]) => Promise<void>; unlock: () => void };
const keyboard = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
const textShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘W' : 'Ctrl+W';

function useTextShortcut() {
  const [status, setStatus] = useState<'off' | 'pending' | 'on' | 'failed'>('off');
  const session = useRef<{ ownsFullscreen: boolean } | null>(null);
  function release() {
    const current = session.current;
    if (!current) return;
    session.current = null;
    keyboard?.unlock();
    if (current.ownsFullscreen && document.fullscreenElement === document.documentElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }
  useEffect(() => {
    const onChange = () => {
      if (session.current && !document.fullscreenElement) {
        release();
        setStatus('off');
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => { document.removeEventListener('fullscreenchange', onChange); release(); };
  }, []);
  async function toggle() {
    if (!keyboard?.lock || status === 'pending') return;
    if (session.current) { release(); setStatus('off'); return; }
    const current = { ownsFullscreen: !document.fullscreenElement };
    session.current = current;
    setStatus('pending');
    try {
      if (current.ownsFullscreen) await document.documentElement.requestFullscreen();
      if (session.current !== current) {
        if (current.ownsFullscreen && document.fullscreenElement === document.documentElement) await document.exitFullscreen();
        return;
      }
      await keyboard.lock(['KeyW']);
      if (session.current === current) setStatus('on');
      else keyboard.unlock();
    } catch {
      if (session.current !== current) return;
      release();
      setStatus('failed');
    }
  }
  return { status, toggle };
}

export function TaskWhiteboard({ board, origin, onApply, onCancel }: {
  board: Whiteboard; origin: DOMRect | null; onApply: (value: Whiteboard) => void; onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const source = useRef(origin);
  const close = useEaDialogMotion(dialog, true, source);
  const svg = useRef<SVGSVGElement>(null);
  const shortcutMode = useTextShortcut();
  const en = useSpotlightLanguage().language === 'en';
  const [title, setTitle] = useState(board.title);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(colors[0]);
  const [route, setRoute] = useState<Route>('elbow');
  const [hover, setHover] = useState<string>();
  const [initial] = useState(() => routeConnectors(tagNodes(board.shapes)));
  const [view, setView] = useState(() => fitView(initial, true));
  const pan = useRef<{ id: number; x: number; y: number; scale: number; view: BoardView } | null>(null);
  const [space, setSpace] = useState(false);
  const [history, setHistory] = useState([initial]);
  const [step, setStep] = useState(0);
  const [preview, setPreview] = useState<Sketch[] | null>(null);
  const [selection, setSelection] = useState<number[]>([]);
  const selected = selection[0] ?? -1;
  const select = (index: number) => setSelection(index < 0 ? [] : [index]);
  const [notice, setNotice] = useState('');
  const [marquee, setMarquee] = useState<{x:number; y:number; width:number; height:number}>();
  const boxStart = useRef<Point | null>(null);
  const moving = useRef<number[]>([]);
  const [exportError, setExportError] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const label = useRef<HTMLInputElement>(null);
  const inlineLabel = useRef<HTMLInputElement>(null);
  const pressed = useRef(-1);
  const [editing, setEditing] = useState(false);
  const shapes = history[step];
  const active = selection.length === 1 ? shapes[selected] : undefined;
  const parentId = active?.mind && shapes.find(s => s.end?.shapeId === active.id && s.start)?.start?.shapeId;
  const parent = parentId ? shapes.find(s => s.mind && s.id === parentId) : undefined;
  const grouped = selection.some(i => shapes[i]?.groupId);
  const canAlign = selection.length > 1 && !grouped && selection.every(i => isNode(shapes[i]));
  const many = selection.length > 1;
  const display = preview ?? shapes;
  const hovered = hover ? display.find(s => s.id === hover) : undefined;
  const selectedArrow = active?.kind === 'arrow' ? display[selected] : undefined;
  const portNode = hovered ?? (!preview && active && isNode(active) ? active : undefined);
  const modified = editing || initial !== shapes || title !== board.title;
  // An HTML input stays readable at every zoom, independently of the SVG scale.
  useLayoutEffect(() => {
    const input = inlineLabel.current, board = svg.current;
    if (!editing || !input || !board || !active) return;
    const area = input.parentElement!;
    const anchor = labelPosition(active);
    const box = bounds(active);
    const place = () => {
      const matrix = board.getScreenCTM();
      if (!matrix) return;
      const at = new DOMPoint(anchor.x, anchor.y).matrixTransform(matrix);
      const rect = area.getBoundingClientRect();
      const width = isNode(active) ? (box.right - box.left) * matrix.a * .86 : 220;
      const w = Math.min(rect.width - 16, clamp(width, 380, 112));
      input.style.width = w + 'px';
      input.style.left = clamp(at.x - rect.left, rect.width - w/2 - 6, w/2 + 6) + 'px';
      input.style.top = clamp(at.y - rect.top, rect.height - 22, 22) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(board);
    return () => observer.disconnect();
  }, [active, editing, view]);
  useEffect(() => {
    if (!modified) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [modified]);
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const matrix = svg.current?.getScreenCTM();
      if (!matrix || gesture.current || pan.current) return;
      const anchor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const ticks = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 300 : 1);
      const factor = Math.exp(-ticks * (event.ctrlKey ? .009 : .002));
      setView(previous => zoomAt(previous, previous.zoom * factor, anchor));
      setHover(undefined);
    }
    const release = () => setSpace(false);
    element.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('blur', release);
    return () => {
      element.removeEventListener('wheel', wheel);
      window.removeEventListener('blur', release);
    };
  }, []);
  const tools = [
    ['select', MousePointer2, en ? 'Select and move' : 'Pilih dan geser'], ['pen', Pencil, en ? 'Pen' : 'Pena'],
    ['rect', Square, en ? 'Rectangle' : 'Kotak', 'R'], ['ellipse', Circle, en ? 'Ellipse' : 'Elips'],
    ['diamond', Diamond, en ? 'Decision' : 'Keputusan'], ['arrow', ArrowUpRight, en ? 'Arrow' : 'Panah', 'A'],
    ['note', StickyNote, en ? 'Sticky note' : 'Catatan'], ['text', Type, en ? 'Text' : 'Teks', 'W'],
  ] as const;

  function chooseTool(id: Tool) {
    stop();
    select(-1);
    setTool(id);
    svg.current?.focus({ preventScroll: true });
  }

  function changeView(next: BoardView) {
    setView(next);
    setHover(undefined);
    svg.current?.focus({ preventScroll: true });
  }

  function commit(next: Sketch[]) {
    const states = [...history.slice(0, step + 1), next].slice(-60);
    setHistory(states); setStep(states.length - 1); setPreview(null);
  }
  function replace(change: Partial<Sketch>) {
    commit(routeConnectors(shapes.map((item, i) => i === selected ? { ...item, ...change } : item)));
  }
  function updateText(text: string) {
    if (!active || text === active.text) return;
    if (!isNode(active)) {
      replace({ text, labelOffset: text.trim() ? active.labelOffset : undefined });
    } else if (active.kind === 'text' || active.kind === 'note') {
      const [x, oldY] = active.points;
      const y = Math.min(oldY, canvas.bottom - labelHeight(text, active.kind === 'note'));
      replace({ text, points: [x, y, x, y] });
    } else replace({ text });
  }
  function editLabel() {
    const index = pressed.current;
    if (!shapes[index]) return;
    stop();
    setTool('select');
    select(index);
    setEditing(true);
  }
  function remove() {
    if (!selection.length) return;
    const ids = new Set(selection.map(i => shapes[i].id).filter(Boolean));
    const topics = new Set(shapes.filter(s => s.mind).map(s => s.id));
    const next = shapes.flatMap((s,i) => {
      if (selection.includes(i)) return [];
      const start = s.start && ids.has(s.start.shapeId), end = s.end && ids.has(s.end.shapeId);
      if ((start || end) && topics.has(s.start?.shapeId) && topics.has(s.end?.shapeId)) return [];
      return [{ ...s, start:start ? undefined : s.start, end:end ? undefined : s.end }];
    });
    commit(routeConnectors(next)); select(-1); setHover(undefined);
  }
  function applyAction(next: Sketch[], picks = selection) {
    commit(next); setSelection(picks); setHover(undefined); setNotice('');
    setTool('select'); svg.current?.focus({preventScroll:true});
  }
  function group(undo = false) {
    if (undo ? !grouped : !many) return;
    const indices = members(shapes,selection);
    const groupId = undo ? undefined : crypto.randomUUID();
    applyAction(shapes.map((s,i) => indices.includes(i) ? {...s,groupId} : s),indices);
  }
  function duplicate() {
    if (!selection.length) return;
    const copy = duplicateSelection(shapes,members(shapes,selection,true));
    if (copy) applyAction(copy.shapes,copy.selection);
    else setNotice(en ? '500 object limit reached' : 'Batas 500 objek tercapai');
  }
  function topic(source?: Sketch, draft?: string) {
    const current = draft === undefined ? shapes : shapes.map((s,i) => i === selected ? {...s,text:draft} : s);
    const next = addTopic(current,view, source ? (en ? 'Branch' : 'Cabang') : (en ? 'Main topic' : 'Topik utama'),
      source && parent && active === source ? source.color : colors[shapes.filter(s => s.mind).length % colors.length],source);
    if (!next) {
      setNotice(en ? 'No room for a topic. Move the map or check the 500 object limit.' : 'Ruang tidak cukup. Geser peta atau periksa batas 500 objek.');
      return;
    }
    const i = next.length-1;
    commit(next); select(i); setNotice(''); setTool('select'); setHover(undefined);
    const at = labelPosition(next[i]);
    if (Math.abs(at.x-view.x)+120 > width/(2*view.zoom) || Math.abs(at.y-view.y)+40 > height/(2*view.zoom))
      setView(fitView(next,true));
    setEditing(true);
  }
  function layer(action: Parameters<typeof reorder>[2]) {
    const next = reorder(shapes,selection,action);
    applyAction(next.shapes,next.selection);
  }
  function nudge(dx: number,dy: number) {
    applyAction(moveSelection(shapes,members(shapes,selection,true),dx,dy));
  }
  function coords(event: PointerEvent<SVGSVGElement>) {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(event.currentTarget.getScreenCTM()!.inverse());
    return { x: clamp(Math.round(p.x), canvas.right, canvas.left), y: clamp(Math.round(p.y), canvas.bottom, canvas.top) };
  }
  function snap(event: PointerEvent<SVGSVGElement>, point: Point, exclude?: string) {
    if (event.altKey) return undefined;
    const scale = event.currentTarget.getScreenCTM()?.a || 1;
    return findConnection(shapes, point, Math.min(28, 15/scale), exclude);
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    setNotice('');
    pressed.current = -1;
    event.currentTarget.focus({ preventScroll: true });
    if (tool === 'pan' || space || event.button === 1) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view, scale: event.currentTarget.getScreenCTM()!.a };
      setHover(undefined);
      return;
    }
    const point = coords(event);
    const { x, y } = point;
    const target = event.target as Element;
    // Capture the hit before pointer capture retargets double-clicks to the SVG.
    const caption = target.closest('[data-line-label]');
    const hit = Number(caption?.getAttribute('data-line-label') ?? target.closest('[data-shape]')?.getAttribute('data-shape') ?? -1);
    pressed.current = hit;
    if (tool === 'text' && shapes[hit]) {
      // Keep the following mouse event from stealing focus back to the SVG.
      event.preventDefault();
      editLabel();
      return;
    }
    if (tool === 'select' && event.shiftKey && hit >= 0) {
      const unit = members(shapes,[hit]);
      setSelection(selection.includes(hit) ? selection.filter(i => !unit.includes(i)) : [...new Set([...selection,...unit])]);
      return;
    }
    if (caption && shapes[hit]) {
      select(hit);
      setHover(undefined);
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { ...point, index: hit, original: shapes[hit], action: 'label' };
      return;
    }
    const end = target.closest<SVGGElement>('[data-end]')?.dataset.end as 'start' | 'end' | undefined;
    const port = target.closest<SVGGElement>('[data-port]')?.dataset;
    const connect = tool === 'arrow' || !!port;
    const move = tool === 'select' && !port && !end;
    const index = end ? selected : move ? hit : shapes.length;
    setHover(undefined);
    if (move && index < 0) {
      select(-1);
      boxStart.current = point;
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (move) {
      const unit = members(shapes,[index]);
      const picks = selection.includes(index) && unit.every(i => selection.includes(i)) ? selection : unit;
      setSelection(picks);
      moving.current = members(shapes,picks,true);
    } else if (!end) select(-1);
    if (index < 0 || index >= 500) return;
    if (move && moving.current.length === 1 && (shapes[index].start || shapes[index].end)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (end || move) {
      gesture.current = { ...point, index, original: shapes[index], action: end ?? 'move' };
      return;
    }
    if (connect) {
      const start: Connection | undefined = port?.node && !event.altKey
        ? { shapeId: port.node, side: port.port as Port } : snap(event, point);
      gesture.current = { ...point, index, action: 'end',
        original: { kind: 'arrow', color, points: [x,y,x,y], text: '', start, route } };
      return;
    }
    if (tool === 'note' || tool === 'text') {
      const px = clamp(x, canvas.right-232, canvas.left), py = clamp(y, canvas.bottom-90, canvas.top);
      commit([...shapes, { id: crypto.randomUUID(), kind: tool, color, points: [px, py, px, py], text: tool === 'note' ? (en ? 'Note' : 'Catatan') : (en ? 'Text' : 'Teks') }]);
      setTool('select'); select(index);
      requestAnimationFrame(() => label.current?.select());
      return;
    }
    if (tool === 'select') return;
    const original: Sketch = { kind: tool, color, points: [x, y, x+1, y+1], text: '' };
    if (isNode(original)) original.id = crypto.randomUUID();
    gesture.current = { ...point, index, original, action: 'create' };
  }
  function draw(event: PointerEvent<SVGSVGElement>, finish = false) {
    if (!event.isPrimary) return;
    const drag = pan.current;
    if (drag) {
      if (drag.id === event.pointerId) setView(constrainView({ zoom: drag.view.zoom,
        x: drag.view.x + (drag.x - event.clientX) / drag.scale,
        y: drag.view.y + (drag.y - event.clientY) / drag.scale }));
      return;
    }
    const g = gesture.current;
    const point = coords(event);
    const { x, y } = point;
    if (boxStart.current) {
      const a = boxStart.current;
      const left = Math.min(a.x,x), top = Math.min(a.y,y), right = Math.max(a.x,x), bottom = Math.max(a.y,y);
      setMarquee({x:left,y:top,width:right-left,height:bottom-top});
      if (finish) {
        const hits = shapes.flatMap((s,i) => {
          const b = extent(s);
          return b.left >= left && b.right <= right && b.top >= top && b.bottom <= bottom ? [i] : [];
        });
        setSelection(members(shapes,hits));
      }
      return;
    }
    if (!g) {
      if (!finish && (tool === 'select' || tool === 'arrow')) setHover(snap(event, point)?.shapeId);
      return;
    }
    const { original, action, index } = g;
    if (Math.hypot(x-g.x,y-g.y) < 3 && (action !== 'create' ||
        (original.kind === 'pen' && pressed.current >= 0 && original.points.length === 4))) {
      setPreview(null);
      return;
    }
    let points = [g.x, g.y, x, y];
    const next = shapes.slice();
    if (action === 'label') {
      next[index] = moveLineLabel(original, x-g.x, y-g.y);
    } else if (action === 'start' || action === 'end') {
      const opposite = action === 'start' ? original.end : original.start;
      const connection = snap(event, point, opposite?.shapeId);
      if (!connection && opposite && !event.altKey && findConnection(shapes,point,0)?.shapeId === opposite.shapeId) {
        setPreview(null); setHover(undefined);
        return;
      }
      setHover(connection?.shapeId);
      points = action === 'start' ? [x, y, ...original.points.slice(-2)] : [...original.points.slice(0,2), x, y];
      next[index] = { ...original, [action]: connection, points };
    } else {
      if (action === 'move') {
        const moved = moveSelection(shapes,moving.current,x-g.x,y-g.y);
        if (finish) commit(moved);
        else setPreview(moved);
        return;
      }
      if (original.kind === 'pen') {
        const path = original.points;
        if (path.length < 4000 && Math.hypot(x - path[path.length-2], y - path[path.length-1]) >= 2) path.push(x, y);
        points = [...path];
      } else if (Math.abs(x-g.x) < 3 || Math.abs(y-g.y) < 3) {
        setPreview(null);
        return;
      }
      next[index] = { ...original, points };
    }
    const routed = action === 'label' ? next : routeConnectors(next);
    if (finish) {
      commit(routed);
      if (index === shapes.length && original.kind === 'arrow' && tool === 'select') select(index);
    } else setPreview(routed);
  }
  function stop() {
    boxStart.current = null;
    setMarquee(undefined);
    pan.current = null;
    gesture.current = null;
    setHover(undefined);
    setPreview(null);
  }
  function exportImage() {
    if (!svg.current) return;
    setExportError(false);
    const clone = svg.current.cloneNode(true) as SVGSVGElement;
    const frame = fitView(shapes, true);
    const scale = Math.min(2 / frame.zoom, 4096 / width);
    clone.setAttribute('viewBox', viewBox(frame));
    clone.setAttribute('width', String(width)); clone.setAttribute('height', String(height));
    clone.querySelectorAll('[data-guide]').forEach(el => el.remove());
    clone.querySelectorAll('g').forEach(el => el.removeAttribute('style'));
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const link = document.createElement('a');
      link.download = (title.trim() || 'Whiteboard') + '.png'; link.href = canvas.toDataURL(); link.click();
    };
    image.onerror = () => { URL.revokeObjectURL(url); setExportError(true); };
    image.src = url;
  }
  return <dialog ref={dialog} className="ea-folder-dialog task-board" aria-labelledby="task-board-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); }}
    onKeyUp={event => { if (event.code === 'Space') setSpace(false); }}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      const modifiedTextKey = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'w';
      if (event.target instanceof HTMLInputElement && !modifiedTextKey) {
        if (event.key === 'Enter') {
          event.preventDefault();
          svg.current?.focus({ preventScroll: true });
        }
        return;
      }
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (key === 'g' || key === 'd') && selection.length) {
        event.preventDefault(); event.stopPropagation();
        if (key === 'g') group(event.shiftKey); else duplicate();
        return;
      }
      if (event.target === svg.current && selection.length) {
        if (active?.mind && !event.shiftKey && (key === 'tab' || (key === 'enter' && parent))) {
          event.preventDefault(); topic(key === 'tab' ? active : parent); return;
        }
        const step = event.shiftKey ? 10 : 1;
        const delta: Record<string,number[]> = {arrowleft:[-step,0],arrowright:[step,0],arrowup:[0,-step],arrowdown:[0,step]};
        if (delta[key]) {event.preventDefault(); nudge(delta[key][0],delta[key][1]); return;}
      }
      if (event.code === 'Space' && event.target === svg.current) {
        event.preventDefault(); setSpace(true); return;
      }
      if (!event.altKey && !event.shiftKey && !(event.ctrlKey && event.metaKey)) {
        const shortcut = tools.find(([, , , key]) => key === event.key.toUpperCase());
        if (shortcut) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat && !gesture.current && !pan.current) {
            chooseTool(shortcut[0]);
          }
          return;
        }
      }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault(); select(-1); setStep(clamp(step + (event.shiftKey ? 1 : -1), history.length - 1));
      }
    }}>
    <EaFolderHeader titleId="task-board-title" title="Whiteboard" onClose={() => close(onCancel)} />
    <div className="task-board-tools">
      <input value={title} aria-label={en ? 'Board title' : 'Nama papan'} maxLength={120} onChange={event => setTitle(event.target.value)} />
      <div className="task-tool-group">{tools.map(([id, Icon, name, key]) =>
        <button type="button" key={id} aria-pressed={id === tool} aria-label={name}
          title={key ? `${name} (${key}${key === 'W' && shortcutMode.status === 'on' ? ' / ' + textShortcut : ''})` : name}
          aria-keyshortcuts={key === 'W' && shortcutMode.status === 'on' ? 'W Control+W Meta+W' : key}
          onClick={() => chooseTool(id)}><Icon />{key && <kbd>{key}</kbd>}</button>)}</div>
      {(tool === 'arrow' || selectedArrow) && <div className="task-tool-group task-routes">
        {(['elbow','straight'] as const).map(mode => <button key={mode} type="button"
          aria-pressed={(selectedArrow ? selectedArrow.route ?? 'straight' : route) === mode}
          onClick={() => { setRoute(mode); if (selectedArrow) replace({ route: mode }); }}>
          {mode === 'elbow' ? <><CornerDownRight />{en ? 'Elbow' : 'Siku-siku'}</> : <><ArrowUpRight />{en ? 'Straight' : 'Lurus'}</>}
        </button>)}
      </div>}
      <div className="task-tool-group">{colors.map(c => <button type="button" key={c} aria-label={(en ? 'Color ' : 'Warna ') + c}
        aria-pressed={(active?.color ?? color) === c} onClick={() => { setColor(c); if (selection.length) commit(shapes.map((s,i) => selection.includes(i) ? {...s,color:c} : s)); }}><span style={{background: c}} /></button>)}</div>
      <div className="task-tool-group">
        {active && !isNode(active) && <button type="button" disabled={!active.labelOffset}
          title={en ? 'Center line label' : 'Kembalikan label ke tengah'} aria-label={en ? 'Center line label' : 'Kembalikan label ke tengah'}
          onClick={() => replace({ labelOffset: undefined })}><LocateFixed /></button>}
        <button type="button" title="Undo" aria-label="Undo" disabled={!step} onClick={() => { select(-1); setStep(step-1); }}><Undo2 /></button>
        <button type="button" title="Redo" aria-label="Redo" disabled={step >= history.length-1} onClick={() => { select(-1); setStep(step+1); }}><Redo2 /></button>
        <button type="button" title={en ? 'Delete selection' : 'Hapus pilihan'} aria-label={en ? 'Delete selection' : 'Hapus pilihan'} disabled={!selection.length} onClick={remove}><Trash2 /></button>
        <button type="button" title="PNG" onClick={exportImage}><Download /> PNG</button>
        {keyboard?.lock && document.fullscreenEnabled && <button type="button" className="task-board-keyboard"
          aria-pressed={shortcutMode.status === 'on'} disabled={shortcutMode.status === 'pending'}
          title={shortcutMode.status === 'on' ? (en ? 'Disable the text shortcut' : 'Matikan pintasan teks') :
            en ? `Enable ${textShortcut} in fullscreen first. In a regular tab this shortcut can close the tab.` :
              `Aktifkan ${textShortcut} di layar penuh dulu. Di tab biasa pintasan ini bisa menutup tab.`}
          onClick={() => void shortcutMode.toggle().then(() => svg.current?.focus({ preventScroll: true }))}>
          <Keyboard /> {textShortcut} · {shortcutMode.status === 'on' ? (en ? 'On' : 'Aktif') : (en ? 'Fullscreen' : 'Layar penuh')}
        </button>}
      </div>
    </div>
    <div className="task-board-tools board-arrange" role="group" aria-label={en ? 'Arrange' : 'Susun objek'}>
      <div className="task-tool-group">
        <button type="button" onClick={() => topic()}><Network /> Mind map</button>
        <button type="button" disabled={!active?.mind} title={en ? 'Child topic (Tab)' : 'Tambah cabang (Tab)'} onClick={() => topic(active)}>
          <PlusCircle /> {en ? 'Branch' : 'Cabang'}</button>
        <button type="button" disabled={!parent} title={en ? 'Sibling topic (Enter)' : 'Cabang sejajar (Enter)'} onClick={() => topic(parent)}>
          <Plus /> {en ? 'Sibling' : 'Sejajar'}</button>
      </div>
      <div className="task-tool-group">
        {([
          ['front', BringToFront, en ? 'Bring to front' : 'Paling depan'],
          ['forward', Layers2, en ? 'Bring forward' : 'Maju satu lapis'],
          ['backward', Layers3, en ? 'Send backward' : 'Mundur satu lapis'],
          ['back', SendToBack, en ? 'Send to back' : 'Paling belakang'],
        ] as const).map(([action,Icon,name]) => <button key={action} type="button" disabled={!selection.length}
          aria-label={name} title={name} onClick={() => layer(action)}><Icon /></button>)}
      </div>
      <div className="task-tool-group">
        <button type="button" disabled={!shapes.length} title={en ? 'Select all' : 'Pilih semua'} aria-label={en ? 'Select all' : 'Pilih semua'}
          onClick={() => { chooseTool('select'); setSelection(shapes.map((_,i) => i)); }}><BoxSelect /></button>
        <button type="button" disabled={!many || (grouped && selection.every(i => shapes[i].groupId === shapes[selected].groupId))} title="Ctrl / ⌘ G" onClick={() => group()}><Group /> {en ? 'Group' : 'Grup'}</button>
        <button type="button" disabled={!grouped} title="Ctrl / ⌘ Shift G" onClick={() => group(true)}><Ungroup /> {en ? 'Ungroup' : 'Pisahkan'}</button>
        <button type="button" disabled={!selection.length} title="Ctrl / ⌘ D" onClick={duplicate}><Copy /> {en ? 'Duplicate' : 'Duplikat'}</button>
      </div>
      <div className="task-tool-group">
        {([
          ['left',AlignStartVertical,en ? 'Align left' : 'Rata kiri'],
          ['center',AlignCenterVertical,en ? 'Align centers horizontally' : 'Rata tengah horizontal'],
          ['top',AlignStartHorizontal,en ? 'Align top' : 'Rata atas'],
          ['middle',AlignCenterHorizontal,en ? 'Align centers vertically' : 'Rata tengah vertikal'],
        ] as const).map(([axis,Icon,name]) => <button key={axis} type="button" disabled={!canAlign}
          title={name} aria-label={name} onClick={() => applyAction(alignSelection(shapes,selection,axis))}><Icon /></button>)}
      </div>
    </div>
    {notice && <small role="status" className="task-shortcut-hint">{notice}</small>}
    {shortcutMode.status === 'failed' && <small className="task-shortcut-hint" role="status">
      {en ? 'Shortcut unavailable. Press W on the canvas for text.' : 'Pintasan tidak tersedia. Tekan W di kanvas untuk menambah teks.'}
    </small>}
    <div className="task-board-space">
      <svg ref={svg} tabIndex={-1} viewBox={viewBox(view)} aria-label="Whiteboard" data-tool={space ? 'pan' : tool}
        onDoubleClick={editLabel} onPointerDown={start} onPointerMove={event => draw(event)}
        onPointerUp={event => { if (event.isPrimary) { draw(event, true); stop(); } }}
        onPointerLeave={() => { if (!gesture.current) setHover(undefined); }}
        onPointerCancel={stop} onLostPointerCapture={stop}>
        <defs><pattern id="task-board-dots" patternUnits="userSpaceOnUse" width="24" height="24"><circle cx="12" cy="12" r="1" fill="#35546a" /></pattern></defs>
        <rect {...canvasRect} fill="#0d1d30" /><rect {...canvasRect} fill="url(#task-board-dots)" />
        {display.map((shape, i) => <g key={i} data-shape={i} data-kind={shape.kind} data-editing={editing && selected === i || undefined}
          data-connected={!!(shape.start || shape.end) || undefined}>
          <Drawing shape={shape} selected={selection.includes(i) || (!!preview && shape === hovered)} />
        </g>)}
        <LineLabels shapes={display} selected={selected} editing={editing} />
        {!editing && !many && portNode && (tool === 'select' || tool === 'arrow') && <Ports node={portNode} snap={!!preview} />}
        {marquee && <rect data-guide="" {...marquee} stroke="#71d9fa" strokeDasharray="5 3" fill="#71d9fa" fillOpacity=".1" pointerEvents="none" />}
        {selectedArrow && <Endpoints arrow={selectedArrow} />}
      </svg>
      {editing && active && <input key={selected} ref={inlineLabel} className="task-board-inline-label" autoFocus
        aria-label={isNode(active) ? (en ? 'Shape label' : 'Label bentuk') : (en ? 'Line label' : 'Label garis')}
        placeholder={en ? 'Type a label' : 'Ketik teks'} defaultValue={active.text} maxLength={180}
        onFocus={event => event.currentTarget.select()}
        onBlur={event => { setEditing(false); updateText(event.currentTarget.value); }}
        onKeyDown={event => {
          event.stopPropagation();
          if (active.mind && event.key === 'Tab' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            topic(active,event.currentTarget.value);
            return;
          }
          if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
          event.preventDefault();
          if (event.key === 'Escape') event.currentTarget.value = active.text;
          svg.current?.focus({ preventScroll: true });
        }} />}
    </div>
    <footer>
      <div className="task-board-zoom" role="group" aria-label={en ? 'Canvas controls' : 'Kontrol kanvas'}>
        <button type="button" aria-pressed={tool === 'pan'} aria-label={en ? 'Pan' : 'Geser kanvas'}
          title={en ? 'Pan (Space + drag)' : 'Geser kanvas (Spasi + seret)'} onClick={() => chooseTool(tool === 'pan' ? 'select' : 'pan')}><Hand /></button>
        <button type="button" aria-label={en ? 'Zoom out' : 'Perkecil'} title={en ? 'Zoom out' : 'Perkecil'} disabled={view.zoom <= minZoom}
          onClick={() => changeView(zoomAt(view, view.zoom / 1.25))}><Minus /></button>
        <button type="button" title={en ? 'Reset zoom' : 'Kembali ke 100%'} onClick={() => changeView(zoomAt(view, 1))}>{Math.round(view.zoom * 100)}%</button>
        <button type="button" aria-label={en ? 'Zoom in' : 'Perbesar'} title={en ? 'Zoom in' : 'Perbesar'} disabled={view.zoom >= maxZoom}
          onClick={() => changeView(zoomAt(view, view.zoom * 1.25))}><Plus /></button>
        <button type="button" aria-label={en ? 'Fit drawing' : 'Tampilkan semua objek'} title={en ? 'Fit drawing' : 'Tampilkan semua objek'}
          onClick={() => changeView(fitView(shapes))}><Scan /></button>
      </div>
      {many ? <small>{selection.length} {en ? 'selected' : 'objek dipilih'}</small> : editing ? <span className="task-board-edit-hint">
        {active?.mind && <><kbd>Tab</kbd> {en ? 'Branch' : 'Cabang'} · </>}
        <kbd>Enter</kbd> {en ? 'Apply' : 'Terapkan'} · <kbd>Esc</kbd> {en ? 'Cancel edit' : 'Batalkan edit'}
      </span> : active ?
        <input ref={label} aria-label={en ? 'Edit text' : 'Edit teks'}
          placeholder={isNode(active) ? (en ? 'Object label' : 'Label objek') : (en ? 'Line label' : 'Label garis')}
          value={active.text} maxLength={180} onChange={event => updateText(event.target.value)} />
        : <small>{shapes.length >= 500 ? (en ? '500 object limit reached' : 'Batas 500 objek tercapai') :
          tool === 'arrow' ? (en ? 'Drag between objects or their dots. Hold Alt for a free end.' : 'Tarik antarobjek atau dari titik sambung. Tahan Alt/Option untuk ujung bebas.') :
          tool === 'text' ? (en ? 'Click the canvas to type. Press Enter to return to the canvas.' : 'Klik kanvas untuk mengetik. Tekan Enter untuk kembali ke kanvas.') :
          tool === 'select' ? (en ? 'Shift-click or drag a box to select multiple objects. Double-click to type.' : 'Shift + klik atau seret area untuk memilih beberapa objek. Klik dua kali untuk mengetik.') :
          (en ? 'W for text. Scroll to zoom. Hold Space and drag to pan.' : 'W untuk teks. Gulir untuk zoom. Tahan Spasi dan seret untuk menggeser kanvas.')}</small>}
      {exportError && <span role="alert">{en ? 'Export failed' : 'Ekspor gagal'}</span>}
      <button type="button" onClick={() => close(onCancel)}>{en ? 'Cancel' : 'Batal'}</button>
      <button type="button" className="ea-primary" onClick={() => close(() => onApply({ ...board, title: title.trim() || 'Whiteboard', shapes }))}>{en ? 'Apply to task' : 'Terapkan ke task'}</button>
    </footer>
  </dialog>;
}
