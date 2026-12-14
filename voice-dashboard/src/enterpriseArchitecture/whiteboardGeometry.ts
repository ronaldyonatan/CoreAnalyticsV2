import type { Connection, Port, Sketch } from './taskDetails';

export const width = 1200, height = 640;
export type Point = { x: number; y: number };
export type BoardView = Point & { zoom: number };
type Box = { left: number; top: number; right: number; bottom: number };
export const ports: Port[] = ['top', 'right', 'bottom', 'left'];
const normal = { top: [0,-1], right: [1,0], bottom: [0,1], left: [-1,0] };
export const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(n, max));
// The legacy 1200 × 640 view stays centred. Persist world coordinates, never zoomed pixels.
export const home: BoardView = { x: width / 2, y: height / 2, zoom: 1 };
export const minZoom = .25, maxZoom = 4;
export const canvas = {
  left: home.x - width / (2 * minZoom), right: home.x + width / (2 * minZoom),
  top: home.y - height / (2 * minZoom), bottom: home.y + height / (2 * minZoom),
};
export function constrainView({ x, y, zoom }: BoardView): BoardView {
  const halfW = width / (2 * zoom), halfH = height / (2 * zoom);
  return { x: clamp(x, canvas.right - halfW, canvas.left + halfW),
    y: clamp(y, canvas.bottom - halfH, canvas.top + halfH), zoom };
}

export function zoomAt(view: BoardView, scale: number, anchor: Point = view): BoardView {
  const zoom = clamp(scale, maxZoom, minZoom);
  return constrainView({ zoom, x: anchor.x + (view.x - anchor.x) * view.zoom / zoom,
    y: anchor.y + (view.y - anchor.y) * view.zoom / zoom });
}

export function viewBox({ x, y, zoom }: BoardView) {
  const w = width / zoom, h = height / zoom;
  return [x - w / 2, y - h / 2, w, h].join(' ');
}

export function fitView(shapes: Sketch[], preserveHome = false): BoardView {
  if (!shapes.length) return home;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const shape of shapes) {
    if (isNode(shape)) {
      const box = bounds(shape);
      left = Math.min(left, box.left); right = Math.max(right, box.right);
      top = Math.min(top, box.top); bottom = Math.max(bottom, box.bottom);
    } else {
      // Include every pen stroke and elbow, not just their endpoints.
      for (let i = 0; i < shape.points.length; i += 2) {
        const x = shape.points[i], y = shape.points[i+1];
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      if (shape.text.trim()) {
        const label = lineLabel(shape);
        left = Math.min(left, label.x - label.w/2); right = Math.max(right, label.x + label.w/2);
        top = Math.min(top, label.y - label.h/2); bottom = Math.max(bottom, label.y + label.h/2);
      }
    }
  }
  if (preserveHome && left >= 0 && top >= 0 && right <= width && bottom <= height) return home;
  const zoom = Math.min(width / (right - left + 64), height / (bottom - top + 64));
  return constrainView({ x: (left + right) / 2, y: (top + bottom) / 2,
    zoom: clamp(zoom, preserveHome ? 1 : maxZoom, minZoom) });
}
export const isNode = (s: Sketch) => s.kind !== 'pen' && s.kind !== 'arrow';
export const labelHeight = (text: string, note: boolean) => Math.max(note ? 90 : 40, Math.ceil([...text].length / 20) * 24 + 20);

// Old boards have no IDs. Give their nodes identities in the editor only, without
// guessing connections for pre-existing freehand arrows.
export function tagNodes(shapes: Sketch[]): Sketch[] {
  return shapes.map(shape => isNode(shape) && !shape.id ? { ...shape, id: crypto.randomUUID() } : shape);
}

export function bounds(shape: Sketch): Box {
  const [x, y, x2, y2] = shape.points;
  if (shape.kind === 'note' || shape.kind === 'text') {
    return { left: x, top: y, right: x + 232, bottom: y + labelHeight(shape.text, shape.kind === 'note') };
  }
  return { left: Math.min(x,x2), top: Math.min(y,y2), right: Math.max(x,x2), bottom: Math.max(y,y2) };
}

const center = (b: Box) => ({ x: Math.round((b.left+b.right)/2), y: Math.round((b.top+b.bottom)/2) });

// Halfway along the visible path, including bends and any zero-length segments.
export function pathMidpoint(points: number[]): Point {
  const length = (i: number) => Math.hypot(points[i]-points[i-2], points[i+1]-points[i-1]);
  let remaining = 0;
  for (let i = 2; i < points.length; i += 2) remaining += length(i) / 2;
  for (let i = 2; i < points.length; i += 2) {
    const segment = length(i);
    if (segment && remaining <= segment) {
      const t = remaining / segment;
      return {
        x: points[i-2] + t * (points[i]-points[i-2]),
        y: points[i-1] + t * (points[i+1]-points[i-1]),
      };
    }
    remaining -= segment;
  }
  return { x: points[0], y: points[1] };
}

export function lineLabel(shape: Sketch) {
  const anchor = pathMidpoint(shape.points);
  const lines = shape.text.trim().match(/.{1,26}(?:\s+|$)|.{1,26}/gu)?.map(line => line.trim()) ?? [''];
  const w = Math.max(...lines.map(line => [...line].length)) * 10 + 20, h = lines.length * 20 + 8;
  const x = clamp(anchor.x + (shape.labelOffset?.x ?? 0), canvas.right-w/2, canvas.left+w/2);
  const y = clamp(anchor.y + (shape.labelOffset?.y ?? 0), canvas.bottom-h/2, canvas.top+h/2);
  return { x, y, w, h, lines, anchor };
}

export function labelPosition(shape: Sketch): Point {
  return isNode(shape) ? center(bounds(shape)) : lineLabel(shape);
}

// Store only the displacement so the label follows the connector when rerouted.
export function moveLineLabel(shape: Sketch, dx: number, dy: number): Sketch {
  const { x, y, w, h, anchor } = lineLabel(shape);
  const offset = {
    x: Math.round(clamp(x+dx, canvas.right-w/2, canvas.left+w/2) - anchor.x),
    y: Math.round(clamp(y+dy, canvas.bottom-h/2, canvas.top+h/2) - anchor.y),
  };
  return { ...shape, labelOffset: offset.x || offset.y ? offset : undefined };
}

export function portPoint(box: Box, side: Port): Point {
  const { x, y } = center(box);
  return side === 'left' || side === 'right' ? { x: box[side], y } : { x, y: box[side] };
}

export function findConnection(shapes: Sketch[], point: Point, tolerance: number, exclude?: string): Connection | undefined {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i];
    if (!shape.id || shape.id === exclude || !isNode(shape)) continue;
    const box = bounds(shape);
    const rx = (box.right-box.left)/2, ry = (box.bottom-box.top)/2;
    const dx = Math.abs(point.x-box.left-rx), dy = Math.abs(point.y-box.top-ry);
    if (!rx || !ry || dx > rx+tolerance || dy > ry+tolerance) continue;
    const distance = (a: number, b: number) => shape.kind === 'ellipse' ? Math.hypot(a,b)
      : shape.kind === 'diamond' ? a+b : Math.max(a,b);
    if (distance(dx/(rx+tolerance), dy/(ry+tolerance)) > 1) continue;
    const { x, y } = center(box);
    const side = dx/rx > dy/ry ? (point.x < x ? 'left' : 'right') : (point.y < y ? 'top' : 'bottom');
    const nearEdge = distance(dx/Math.max(1,rx-tolerance), dy/Math.max(1,ry-tolerance)) >= 1;
    return { shapeId: shape.id, side: nearEdge ? side : 'auto' };
  }
}

function facing(box: Box, other: Point, target?: Box): Port {
  const c = center(box);
  const dx = other.x-c.x, dy = other.y-c.y;
  // Prefer the gap between the two boxes over a line through their interiors.
  const gapX = target ? Math.max(box.left-target.right, target.left-box.right) : Math.max(box.left-other.x, other.x-box.right);
  const gapY = target ? Math.max(box.top-target.bottom, target.top-box.bottom) : Math.max(box.top-other.y, other.y-box.bottom);
  return gapX >= gapY ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
}

function stub(p: Point, side: Port | undefined, other?: Box): Point {
  if (!side) return p;
  const [dx,dy] = normal[side];
  let length = 22;
  if (other && (dx ? p.y >= other.top && p.y <= other.bottom : p.x >= other.left && p.x <= other.right)) {
    const gap = dx > 0 ? other.left-p.x : dx < 0 ? p.x-other.right : dy > 0 ? other.top-p.y : p.y-other.bottom;
    if (gap >= 0) length = Math.min(length, Math.floor(gap/2));
  }
  return { x: clamp(p.x+dx*length, canvas.right, canvas.left), y: clamp(p.y+dy*length, canvas.bottom, canvas.top) };
}

function crosses(a: Point, b: Point, box: Box) {
  if (a.x === b.x) return a.x >= box.left && a.x <= box.right &&
    Math.max(a.y,b.y) > box.top && Math.min(a.y,b.y) < box.bottom;
  return a.y >= box.top && a.y <= box.bottom && Math.max(a.x,b.x) > box.left && Math.min(a.x,b.x) < box.right;
}

function simplify(path: Point[]) {
  const result: Point[] = [];
  for (const p of path) {
    const a = result.at(-2), b = result.at(-1);
    if (b && b.x === p.x && b.y === p.y) continue;
    // Only remove a waypoint if it lies between the other two. Otherwise
    // a turnaround could hide the short perpendicular segment at a port.
    if (a && b && ((a.x === b.x && b.x === p.x && (b.y-a.y)*(p.y-b.y)>0)
        || (a.y === b.y && b.y === p.y && (b.x-a.x)*(p.x-b.x)>0))) result.pop();
    result.push(p);
  }
  return result;
}

// Try a direct bend, a middle lane and lanes outside either endpoint. Only
// endpoint boxes participate, so dragging stays linear in the number of shapes.
function elbow(start: Point, end: Point, from?: Port, to?: Port, source?: Box, target?: Box) {
  const a = stub(start, from, target), b = stub(end, to, source);
  const boxes = [source,target].filter((box): box is Box => !!box);
  const midX = Math.round((a.x+b.x)/2), midY = Math.round((a.y+b.y)/2);
  const candidates = [
    [{ x: midX, y: a.y }, { x: midX, y: b.y }],
    [{ x: a.x, y: midY }, { x: b.x, y: midY }],
    [{ x: b.x, y: a.y }], [{ x: a.x, y: b.y }],
    ...boxes.flatMap(box => [Math.max(canvas.left,box.left-22), Math.min(canvas.right,box.right+22)])
      .map(x => [{ x, y: a.y }, { x, y: b.y }]),
    ...boxes.flatMap(box => [Math.max(canvas.top,box.top-22), Math.min(canvas.bottom,box.bottom+22)])
      .map(y => [{ x: a.x, y }, { x: b.x, y }]),
  ];
  let best = [start,end], score = Infinity;
  for (const bends of candidates) {
    const path = simplify([start,a,...bends,b,end]);
    let cost = path.length * 14;
    for (let i=1; i<path.length; i++) {
      const p = path[i-1], q = path[i];
      if (i > 1 && (path[i-2].x === p.x ? p.x === q.x : p.y === q.y)) cost += 100000;
      cost += Math.abs(p.x-q.x) + Math.abs(p.y-q.y);
      if (boxes.some(box => crosses(p,q,box))) cost += 10000;
    }
    if (cost < score) { score = cost; best = path; }
  }
  return best.flatMap(p => [p.x,p.y]);
}

export function routeConnectors(shapes: Sketch[]): Sketch[] {
  const nodes = new Map<string,Box>();
  for (const item of shapes) if (isNode(item) && item.id) nodes.set(item.id,bounds(item));
  return shapes.map(item => {
    if (item.kind !== 'arrow' || (!item.start && !item.end && item.route !== 'elbow')) return item;
    const pts = item.points;
    const source = item.start && nodes.get(item.start.shapeId);
    const target = item.end && nodes.get(item.end.shapeId);
    const a = source ? center(source) : { x: pts[0], y: pts[1] };
    const b = target ? center(target) : { x: pts.at(-2)!, y: pts.at(-1)! };
    const from = source && item.start && (item.start.side === 'auto' ? facing(source,b,target) : item.start.side);
    const to = target && item.end && (item.end.side === 'auto' ? facing(target,a,source) : item.end.side);
    const start = source && from ? portPoint(source,from) : a;
    const end = target && to ? portPoint(target,to) : b;
    const points = item.route === 'elbow' ? elbow(start,end,from,to,source,target) : [start.x,start.y,end.x,end.y];
    return { ...item, points };
  });
}

export function removeShape(shapes: Sketch[], index: number) {
  const id = shapes[index]?.id;
  const remaining = shapes.filter((_, i) => i !== index);
  if (!id) return remaining;
  // Retain the last endpoint if its node is deleted so it can be reattached.
  return routeConnectors(remaining.map(item => {
    if (item.start?.shapeId === id) return { ...item, start: undefined };
    if (item.end?.shapeId === id) return { ...item, end: undefined };
    return item;
  }));
}

export type Layer = 'front' | 'back' | 'forward' | 'backward';
export function reorder(shapes: Sketch[], selected: number[], layer: Layer) {
  const picked = new Set(selected);
  const order = shapes.map((_, i) => i);
  const reverse = layer === 'back' || layer === 'backward';
  if (reverse) order.reverse();
  if (layer === 'front' || layer === 'back') {
    order.sort((a,b) => Number(picked.has(a)) - Number(picked.has(b)));
  } else {
    for (let i = order.length-2; i >= 0; i--) {
      if (picked.has(order[i]) && !picked.has(order[i+1])) [order[i],order[i+1]] = [order[i+1],order[i]];
    }
  }
  if (reverse) order.reverse();
  return { shapes: order.map(i => shapes[i]), selection: order.flatMap((i,j) => picked.has(i) ? [j] : []) };
}

export function extent(shape: Sketch): Box {
  if (isNode(shape)) return bounds(shape);
  const xs = shape.points.filter((_,i) => !(i%2)), ys = shape.points.filter((_,i) => i%2);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export function members(shapes: Sketch[], indices: number[], descendants = false) {
  const result = new Set(indices);
  // Resolve each group and subtree once, even if a manual connection forms a cycle.
  const groups = new Map<string, number[]>(), children = new Map<string, number[]>();
  const topics = new Map(shapes.flatMap((s,i) => s.mind ? [[s.id,i] as const] : []));
  shapes.forEach((s,i) => {
    if (s.groupId) {
      if (!groups.has(s.groupId)) groups.set(s.groupId, []);
      groups.get(s.groupId)!.push(i);
    }
    if (descendants && s.start && s.end && topics.has(s.end.shapeId)) {
      const id = s.start.shapeId;
      if (!children.has(id)) children.set(id, []);
      children.get(id)!.push(topics.get(s.end.shapeId)!);
    }
  });
  for (const i of result) {
    const s = shapes[i];
    if (s.groupId) {
      groups.get(s.groupId)?.forEach(j => result.add(j));
      groups.delete(s.groupId);
    }
    if (s.mind && s.id) children.get(s.id)?.forEach(j => result.add(j));
  }
  return [...result];
}

function translated(s: Sketch, dx: number, dy: number): Sketch {
  return { ...s, points: s.points.map((v,i) => v + (i%2 ? dy : dx)) };
}

export function moveSelection(shapes: Sketch[], selection: number[], dx: number, dy: number) {
  const moving = new Set(selection);
  let left = -Infinity, right = Infinity, top = -Infinity, bottom = Infinity;
  for (const i of selection) {
    const b = extent(shapes[i]);
    left = Math.max(left, canvas.left-b.left); right = Math.min(right, canvas.right-b.right);
    top = Math.max(top, canvas.top-b.top); bottom = Math.min(bottom, canvas.bottom-b.bottom);
  }
  return routeConnectors(shapes.map((s,i) => moving.has(i)
    ? translated(s,clamp(dx,right,left),clamp(dy,bottom,top)) : s));
}

export function duplicateSelection(shapes: Sketch[], selection: number[]) {
  const ids = new Map<string,string>(), groups = new Map<string,string>();
  const selected = new Set(selection);
  for (const i of selected) {
    const s = shapes[i];
    if (s.id) ids.set(s.id,crypto.randomUUID());
    if (s.groupId && !groups.has(s.groupId)) groups.set(s.groupId,crypto.randomUUID());
  }
  const ref = (c?: Connection) => c && ids.has(c.shapeId) ? {...c,shapeId:ids.get(c.shapeId)!} : undefined;
  const copies = shapes.flatMap((s,i) => {
    const start = ref(s.start), end = ref(s.end);
    if (!selected.has(i) && !(start && end)) return [];
    return [{...s, id:s.id && ids.get(s.id), groupId:s.groupId && groups.get(s.groupId), start, end}];
  });
  if (copies.length + shapes.length > 500) return;
  const picks = copies.map((_,i) => shapes.length+i);
  return { shapes: moveSelection([...shapes,...copies], picks, 32, 32), selection: picks };
}

export function addTopic(shapes: Sketch[], view: BoardView, text: string, color: string, parent?: Sketch) {
  if (shapes.length + (parent ? 2 : 1) > 500) return;
  const origin = parent ? center(bounds(parent)) : view;
  const nodes = shapes.filter(isNode).map(bounds);
  const incoming = parent && shapes.find(s => s.end?.shapeId === parent.id && s.start);
  const ancestor = incoming && shapes.find(s => s.id === incoming.start?.shapeId);
  const direction = ancestor && center(bounds(ancestor)).x > origin.x ? -1 : 1;
  const sides = !parent ? [0] : ancestor ? [direction] : [1,-1];
  const w = parent ? 90 : 115;
  for (let row = 0; row < 64; row++) {
    const y = Math.round(clamp(origin.y,canvas.bottom-36,canvas.top+36) + Math.ceil(row/2)*(row%2 ? 96 : -96));
    if (y-36 < canvas.top || y+36 > canvas.bottom) continue;
    for (const side of sides) {
      const x = Math.round(origin.x + side*290);
      if (x-w < canvas.left || x+w > canvas.right || nodes.some(b =>
        x+w+14 > b.left && x-w-14 < b.right && y+44 > b.top && y-44 < b.bottom)) continue;
      const id = crypto.randomUUID();
      const topic: Sketch = { id, mind:true, kind:parent ? 'rect' : 'ellipse', text, color, points:[x-w,y-36,x+w,y+36] };
      const result = [...shapes];
      if (parent?.id) result.push({kind:'arrow',route:'elbow',points:[origin.x,origin.y,x,y],text:'',color,
        start:{shapeId:parent.id,side:side > 0 ? 'right' : 'left'},end:{shapeId:id,side:side > 0 ? 'left' : 'right'}});
      return routeConnectors([...result,topic]);
    }
  }
}

export function alignSelection(shapes: Sketch[], indices: number[], axis: 'left'|'top'|'center'|'middle') {
  const boxes = indices.map(i => bounds(shapes[i]));
  const left = Math.min(...boxes.map(b => b.left)), top = Math.min(...boxes.map(b => b.top));
  const right = Math.max(...boxes.map(b => b.right)), bottom = Math.max(...boxes.map(b => b.bottom));
  const next = shapes.slice();
  indices.forEach((i,j) => {
    const b = boxes[j];
    const dx = axis === 'left' ? left-b.left : axis === 'center' ? Math.round((left+right-b.left-b.right)/2) : 0;
    const dy = axis === 'top' ? top-b.top : axis === 'middle' ? Math.round((top+bottom-b.top-b.bottom)/2) : 0;
    next[i] = translated(shapes[i],dx,dy);
  });
  return routeConnectors(next);
}
