import {useLayoutEffect, useRef} from 'react';
import type {ChartResult} from './visualization/chartTypes';

// A dashboard owns one cache. Unchanged queries can stay in flight across
// consecutive clicks. Cancelled requests leave the barrier immediately.
type Ticket = {commit?:()=>void};
const pending = new WeakMap<object,Set<Ticket>>();
export function joinChartUpdate(owner:object, signal:AbortSignal) {
  const group = pending.get(owner) ?? new Set<Ticket>();
  pending.set(owner,group);
  const ticket:Ticket = {};
  group.add(ticket);
  function flush() {
    if (!group.size || Array.from(group).some(item=>!item.commit)) return;
    const ready = Array.from(group);
    group.clear();
    for (const item of ready) item.commit?.();
  }
  signal.addEventListener('abort',()=>{
    if (group.delete(ticket)) queueMicrotask(flush);
  },{once:true});
  return (commit:()=>void)=>{
    if (signal.aborted) return;
    ticket.commit=commit;
    queueMicrotask(flush);
  };
}

// Capture the currently painted shapes before the query replaces them. Keep
// all labels, tooltips, totals and click targets bound to real query results.
const shapes = [
  '.recharts-bar-rectangle path', '.recharts-pie-sector path', '.recharts-line-curve',
  '.recharts-area-area', '.recharts-area-curve', '.recharts-radar-polygon path',
  '.recharts-radial-bar-sector', '.recharts-treemap-rectangle', '.recharts-line-dot',
  '.recharts-area-dot', '.cl-track i', 'svg:not(.recharts-surface) > rect', 'svg:not(.recharts-surface) > g > path', '.recharts-radar-dot',
].join(',');
const geometry = (element:SVGElement | HTMLElement) => {
  if (element instanceof HTMLElement) return {width:element.style.width};
  if (element.tagName === 'rect') return Object.fromEntries(['x','y','width','height'].map(k=>[k,(element.getAttribute(k)??0)+'px']));
  if (element.tagName === 'circle') return {cx:element.getAttribute('cx')+'px',cy:element.getAttribute('cy')+'px'};
  const d=element.getAttribute('d');
  return d ? {d:'path("'+d+'")'} : {};
};
const timing={duration:580,easing:'cubic-bezier(.37,0,.23,1)'};

export function useChartTransition(result:ChartResult|null, loading:boolean) {
  const root=useRef<HTMLDivElement>(null);
  const before=useRef<{result:ChartResult; paths:Keyframe[]} | null>(null);
  useLayoutEffect(()=>{
    const node=root.current;
    const previous=before.current;
    before.current=null;
    if (!node || !result || !node.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (loading) {
      before.current={result,paths:Array.from(node.querySelectorAll<SVGElement>(shapes),geometry)};
      return;
    }
    if (!previous || previous.result===result) return;
    const animations:Animation[]=[];
    const paths=node.querySelectorAll<SVGElement>(shapes);
    // Never morph a ranked category into a different one after sorting or filtering.
    const stable=result.rows.length===previous.result.rows.length &&
      result.rows.every(({dimension,series},i)=>dimension===previous.result.rows[i].dimension && series===previous.result.rows[i].series);
    const sameCount=paths.length===previous.paths.length;
    paths.forEach((path,i)=>{
      const from=previous.paths[i], to:Keyframe=geometry(path);
      if (stable && sameCount && from.d && to.d && from.d!==to.d &&
          String(from.d).replace(/[^a-z]/gi,'')===String(to.d).replace(/[^a-z]/gi,'')) {
        animations.push(path.animate([from,to],timing));
      } else if (stable && sameCount && ((from.cx && to.cx) || (from.width && to.width))) {
        animations.push(path.animate([from,to],timing));
      } else if ((!stable || !sameCount || from.d!==to.d) && path.matches('.recharts-bar-rectangle path')) {
        animations.push(path.animate([
          {transformBox:'fill-box',transformOrigin:'center bottom',transform:'scaleY(.85)'},
          {transformBox:'fill-box',transformOrigin:'center bottom',transform:'none'},
        ],timing));
      }
    });
    return ()=>animations.forEach(animation=>animation.cancel());
  },[loading,result]);
  return root;
}
