export const maxInlineImageLength = 250_000;
export const maxInlineImageTotal = 800_000;
export const inlineImage = /^data:image\/(?:webp|png|jpeg);base64,[a-z0-9+/]+={0,2}$/i;

const limitOffset = (offset: number) => Math.min(5000, Math.max(-5000, offset));

export function blockOffset(image: HTMLElement, axis: 'x' | 'y') {
  const offset = Number(axis === 'x' ? image.dataset.x : image.dataset.y);
  return Number.isFinite(offset) ? limitOffset(offset) : 0;
}

export function positionBlock(image: HTMLElement, x: number, y: number) {
  image.dataset.x = String(Math.round(limitOffset(x) * 10) / 10);
  image.dataset.y = String(Math.round(limitOffset(y) * 10) / 10);
  image.style.transform = `translate(${image.dataset.x}%, ${image.dataset.y}%)`;
}

// Preserve presentation formatting while rejecting executable content and arbitrary attributes.
export function safeHtml(html: string) {
  const parsed = document.createElement('template');
  parsed.innerHTML = html;
  const allowed = new Set(['P', 'DIV', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'UL', 'OL', 'LI', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'SPAN', 'FONT', 'A', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'HR', 'IMG', 'FIGURE', 'FIGCAPTION', 'SUP', 'SUB']);
  const dropped = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'FORM', 'INPUT']);
  const output = document.createElement('div');
  const safeColor = (value: string) => /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i.test(value.trim());
  const sizes: Record<string, string> = { '2': '12px', '3': '16px', '4': '19px', '5': '24px', '6': '30px' };
  let inlineLength = 0;
  const copy = (node: Node, target: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { target.appendChild(document.createTextNode(node.textContent ?? '')); return; }
    if (!(node instanceof HTMLElement) || dropped.has(node.tagName)) return;
    const element = allowed.has(node.tagName) ? document.createElement(node.tagName === 'FONT' ? 'span' : node.tagName.toLowerCase()) : null;
    const parent = element ?? target;
    if (element) {
      if (node.tagName === 'HR' && node.hasAttribute('data-slide-break')) element.setAttribute('data-slide-break', '');
      if (node.tagName === 'DIV' && ['columns', 'callout', 'title', 'metrics', 'briefing-slide', 'briefing-cover', 'briefing-orb', 'briefing-image', 'briefing-path', 'infographic-flow'].includes(node.dataset.layout ?? '')) {
        element.dataset.layout = node.dataset.layout;
      }
      const color = node.style.color || (node.tagName === 'FONT' ? node.getAttribute('color') ?? '' : '');
      const background = node.style.backgroundColor;
      if (safeColor(color)) element.style.color = color;
      if (safeColor(background)) element.style.backgroundColor = background;
      if (['left', 'center', 'right', 'justify'].includes(node.style.textAlign)) element.style.textAlign = node.style.textAlign;
      const size = node.tagName === 'FONT' ? sizes[node.getAttribute('size') ?? ''] : node.style.fontSize;
      if (size && /^(1[0-9]|2[0-9]|3[0-6])px$/.test(size)) element.style.fontSize = size;
      if (node.tagName === 'IMG') {
        const src = node.getAttribute('src') ?? '';
        if (src.length <= maxInlineImageLength && inlineImage.test(src)) {
          if (inlineLength + src.length > maxInlineImageTotal) return;
          inlineLength += src.length;
          element.setAttribute('src', src);
        } else if (/^\/rkat-art\/it-(?:0[1-9]|1[0-5])\.webp$/.test(src)) {
          element.setAttribute('src', src);
        } else {
          try {
            const url = new URL(src);
            if (url.protocol !== 'https:') return;
            element.setAttribute('referrerpolicy', 'no-referrer');
            element.setAttribute('src', url.href);
          } catch { return; }
        }
        element.setAttribute('alt', node.getAttribute('alt') ?? '');
        element.setAttribute('draggable', 'false');
      }
      if (node.hasAttribute('data-x') || node.hasAttribute('data-y')) {
        positionBlock(element, blockOffset(node, 'x'), blockOffset(node, 'y'));
      }
      const width = Number(node.dataset.width);
      if (Number.isFinite(width) && width >= 44 && width <= 2000) {
        element.dataset.width = String(width);
        element.style.width = `${width}px`;
        element.style.maxWidth = '100%';
      }
      if (['P', 'DIV', 'H2', 'H3', 'H4'].includes(node.tagName) && node.hasAttribute('data-text-box')) element.setAttribute('data-text-box', '');
      const height = Number(node.dataset.height);
      if (Number.isFinite(height) && height >= 28 && height <= 1500) {
        element.dataset.height = String(height);
        if (node.tagName === 'IMG') element.style.height = `${height}px`;
        else element.style.minHeight = `${height}px`;
      }
      const font = Number(node.dataset.blockFont);
      if (Number.isFinite(font) && font >= 12 && font <= 72) {
        element.dataset.blockFont = String(font);
        element.style.fontSize = `${font}px`;
      }
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') ?? '';
        try { const url = new URL(href); if (['https:', 'http:'].includes(url.protocol)) { element.setAttribute('href', url.href); element.setAttribute('target', '_blank'); element.setAttribute('rel', 'noopener noreferrer'); } } catch { /* Invalid links remain plain content. */ }
      }
      target.appendChild(element);
    }
    node.childNodes.forEach(child => copy(child, parent));
  };
  parsed.content.childNodes.forEach(node => copy(node, output));
  return output.innerHTML;
}

export function legacyHtml(text: string) {
  const parent = document.createElement('div');
  text.split('\n').forEach(line => {
    const p = document.createElement('p');
    line.split(/(\*\*[^*\n]+\*\*)/g).forEach(part => {
      if (part.startsWith('**') && part.endsWith('**')) { const strong = document.createElement('strong'); strong.textContent = part.slice(2, -2); p.appendChild(strong); }
      else p.appendChild(document.createTextNode(part));
    });
    if (!p.textContent) p.appendChild(document.createElement('br'));
    parent.appendChild(p);
  });
  return parent.innerHTML;
}

export function narrativeSlides(html: string) {
  const content = document.createElement('div');
  content.innerHTML = html;
  const range = document.createRange();
  range.selectNodeContents(content);
  const slides: string[] = [];
  const appendSlide = () => {
    const slide = document.createElement('div');
    slide.appendChild(range.cloneContents());
    slides.push(slide.innerHTML);
  };
  for (const divider of content.querySelectorAll('hr[data-slide-break]')) {
    range.setEndBefore(divider);
    appendSlide();
    range.setStartAfter(divider);
    range.setEnd(content, content.childNodes.length);
  }
  appendSlide();
  return slides;
}
