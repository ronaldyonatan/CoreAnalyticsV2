import { createElement } from 'react';
import type { CSSProperties, ReactNode } from 'react';

export const TEMPLATE_LIMIT = 48000;
export const BLANK_TEMPLATE = `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:14px;border:1px solid var(--core-border-strong);border-radius:12px">
  <strong style="flex:1;font-size:20px">Judul dashboard</strong>
  <div data-slot="bulan" style="flex:1"></div>
  <div data-slot="tahun" style="flex:1"></div>
  <div data-slot="healthcare" style="flex:2"></div>
</div>`;

const tags = new Set('div section article aside header footer main span p h1 h2 h3 h4 h5 h6 strong b small em i u s mark sub sup br hr ul ol li dl dt dd pre code blockquote table caption thead tbody tfoot tr th td'.split(' '));
const attrs = new Set(['style','title','colspan','rowspan','data-slot','data-view','data-when','data-expand','class']);
const classes = new Set('daily-page-header daily-page-title daily-page-status-dot daily-themed-card daily-comingsoon-badge daily-comingsoon-global daily-comingsoon-global-ribbon daily-comingsoon-global-title daily-comingsoon-global-subtitle daily-comingsoon-global-footnote daily-comingsoon-global-dot daily-kpi-preview-chip'.split(' '));
const property = /^(?:display|box-sizing|position|inset|left|top|right|bottom|z-index|(?:min-|max-)?(?:height|width)|(?:margin|padding|border)(?:-[a-z-]+)?|color|background(?:-[a-z-]+)?|box-shadow|font(?:-[a-z-]+)?|text-(?:align|transform|decoration|shadow|overflow)|line-height|white-space|word-break|overflow(?:-[xy]|-wrap)?|letter-spacing|opacity|transform|vertical-align|flex(?:-[a-z-]+)?|align-[a-z-]+|justify-[a-z-]+|place-[a-z-]+|(?:row-|column-)?gap|grid(?:-[a-z-]+)?|order|list-style-type)$/;
const functions = new Set('rgb rgba hsl hsla var calc min max clamp repeat minmax linear-gradient radial-gradient color-mix rotate translate translatex translatey scale'.split(' '));

function readStyle(element: HTMLElement) {
  const result: Record<string,string> = {};
  const css = element.style;
  const raw = element.getAttribute('style') || '';
  if (/\\|\/\*|@|url\s*\(|expression\s*\(|[{}<>]/i.test(raw)) throw Error('CSS eksternal dan skrip tidak diizinkan.');
  for (const declaration of css.cssText.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    const key = declaration.slice(0,colon).trim();
    const value = declaration.slice(colon+1).trim();
    if (!property.test(key) || (key === 'position' && !['relative','static','absolute'].includes(value))
        || Array.from(value.matchAll(/([\w-]+)\s*\(/g)).some(m => !functions.has(m[1].toLowerCase()))) {
      throw Error('CSS tidak didukung di template · '+key);
    }
    result[key.replace(/-([a-z])/g, (_,letter) => letter.toUpperCase())] = value;
  }
  return result as CSSProperties;
}

type TemplatePart = string | {
  tag:string; style:CSSProperties; title?:string; className?:string; colSpan?:number; rowSpan?:number;
  slot?:string; view?:string; when?:string; children:TemplatePart[];
};
type Parsed = {parts:TemplatePart[]; slots:string[]; views:string[]; header:boolean; expand?:string; error?:string};

// Parse inert markup, then rebuild only allowed elements as React nodes. Never
// insert user markup, event handlers or arbitrary attributes into the live DOM.
export function parseTemplate(html: string): Parsed {
  const slots:string[] = [], views:string[] = [];
  let count=0, header=false;
  try {
    if (html.length > TEMPLATE_LIMIT) throw Error('HTML terlalu panjang.');
    const fragment = document.createElement('template');
    fragment.innerHTML = html;
    const parse = (parent: ParentNode, depth: number): TemplatePart[] => {
      if (depth > 28) throw Error('Susunan elemen terlalu dalam.');
      const items: TemplatePart[] = [];
      for (const node of Array.from(parent.childNodes)) {
        if (node.nodeType === Node.COMMENT_NODE) continue;
        if (++count>1800) throw Error('Terlalu banyak elemen dalam satu template.');
        if (node.nodeType === Node.TEXT_NODE) {
          if (node.textContent?.trim() || node.textContent === ' ') items.push(node.textContent);
          continue;
        }
        const el = node as HTMLElement;
        const tag = el.localName;
        if (!tags.has(tag) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') throw Error('Elemen tidak didukung · <'+tag+'>');
        for (const name of el.getAttributeNames()) if (!attrs.has(name)) throw Error('Atribut tidak didukung · '+name);
        if (el.className && el.className.split(/\s+/).some(c => c && !classes.has(c))) throw Error('Gunakan style inline untuk kelas kustom.');
        const {slot,view,when} = el.dataset;
        if (tag === 'header') header=true;
        if (slot !== undefined) {
          if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(slot) || slots.includes(slot) || slots.length>=12)
            throw Error('Gunakan nama slot yang unik, maksimal 12 slot.');
          if (!['div','span','section','td'].includes(tag) || el.childElementCount || el.textContent?.trim()) throw Error('Gunakan elemen kosong untuk slot '+slot+'.');
          slots.push(slot);
        }
        if (view && !views.includes(view)) views.push(view);
        const span = (attr:string) => el.hasAttribute(attr) ? Math.max(1,Math.min(24,Number(el.getAttribute(attr))||1)) : undefined;
        items.push({tag, style:readStyle(el), title:el.title||undefined, className:el.className||undefined,
          colSpan:span('colspan'), rowSpan:span('rowspan'), slot, view, when, children:parse(el,depth+1)});
      }
      return items;
    };
    const parts = parse(fragment.content,0);
    const expand = fragment.content.firstElementChild?.getAttribute('data-expand')?.trim().slice(0,150);
    return {parts,slots,views,header,expand};
  } catch (e) {
    return {parts:[],slots:[],views:[],header:false,error:e instanceof Error ? e.message : 'HTML tidak valid.'};
  }
}

export function renderTemplate(template: Parsed, renderSlot: (name:string) => ReactNode,
                               view?:string, active = new Set<string>()):ReactNode {
  if (template.error) return createElement('p',{role:'alert'},template.error);
  const current = view && template.views.includes(view) ? view : template.views[0];
  const render = (part:TemplatePart,key:number):ReactNode => {
    if (typeof part === 'string') return part;
    const {tag,slot,view,when,children,...props} = part;
    if (view && view !== current) return null;
    const content = slot ? renderSlot(slot) : when && !active.has(when) ? '0' : children.map(render);
    return createElement(tag,{key,...props},tag === 'hr'||tag === 'br' ? undefined : content);
  };
  return template.parts.map(render);
}
