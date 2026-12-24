import type { CoreThemeId } from './themes';

// Each seal faces the reader. The cut-paper border around it follows the
// corner of the folder, leaving the middle free for form labels and values.
const seals: Record<CoreThemeId, string> = {
  'lyra-dawn': 'M0-24Q2-3 18 0Q2 3 0 24Q-2 3-18 0Q-2-3 0-24ZM10-19l2 5 5 2-5 2-2 5-2-5-5-2 5-2ZM-12 7l5 5-5 5-5-5Z',
  'aureum-eclipse': 'M0-16a16 16 0 1 0 .01 0ZM0-9a9 9 0 1 0 .01 0ZM-4-19 0-26 4-19ZM-4 19 0 26 4 19ZM-19-4-26 0-19 4ZM19-4 26 0 19 4Z',
  'crimson-nebula': 'M0-25C22 0-8-5 2 20Q-18 4 0-25ZM-14-12Q-27 5-4 21Q-16 5-14-12ZM14-9Q25 8 5 20Q15 5 14-9Z',
  'saturn-veil': 'M0-15a15 15 0 1 0 .01 0ZM-26 14Q-32 7-5-6Q21-18 26-14Q29-7 4 6Q-18 17-26 14Z',
  'lunar-eclipse': 'M10-21A22 22 0 1 0 19 15A20 20 0 0 1 10-21ZM12-10l3 6 6 3-6 3-3 6-3-6-6-3 6-3Z',
  'cosmic-black': 'M0-26 6-6 21-17 10 0 21 17 6 6 0 26-6 6-21 17-10 0-21-17-6-6ZM0-7 5 0 0 7-5 0Z',
  aurora: 'M-22 3Q-13-32 0-9T22-12Q13 23 0 1T-22 3ZM-22 20Q-13-15 0 8T22 5Q13 40 0 18T-22 20Z',
  solaris: 'M-20-2a20 20 0 0 1 40 0ZM-24 2H24L0 8ZM-14 11H14L0 18Z',
  obsidian: 'M0-25 20 0 0 25-20 0ZM0-15 11 0 0 15-11 0ZM0-8 5 0 0 8-5 0Z',
  quartz: 'M0-25 13-12 7 15 0 25-7 15-13-12ZM0-18 5-10 0 16-5-10ZM-23-8-15-4-11 14ZM23-8 15-4 11 14Z',
  'lunar-dawn': 'M0-24 8-14 5-6 20-13 14 0 24 9 6 8 0 24-6 8-24 9-14 0-20-13-5-6-8-14ZM0-9 9 0 0 9-9 0Z',
  'jec-horizon': 'M-22-12 0-22 22-12 0-15ZM-22 0 0-10 22 0 0-3ZM-22 12 0 2 22 12 0 9ZM0 13 5 17 0 22-5 17Z',
  'jec-skywave': 'M-25 0 0-25 25 0 0 25ZM-14 0 0-14 14 0 0 14ZM0-19 3-3 19 0 3 3 0 19-3 3-19 0-3-3Z',
};

export function folderMotif(id: CoreThemeId, ink: string) {
  // Two ranks of alternating diamond and feather cuts. Use one cached image
  // per theme, including for nested native dialogs and portals outside React.
  const rays = Array.from({ length: 13 }, (_, i) =>
    `<use href="#${i % 2 ? 'diamond' : 'feather'}" transform="rotate(${i * 7.5})"/>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" fill="${ink}" fill-rule="evenodd">
    <defs>
      <path id="feather" d="M104 0l18-6 29 6-29 6ZM115 0l8-3 14 3-14 3ZM145-4l47 4-47 4 14-4Z"/>
      <path id="diamond" d="M106 0l10-5 10 5-10 5ZM131 0l22-5 17 5-17 5ZM142 0l10-2 8 2-8 2Z"/>
      <linearGradient id="fade" x2="0" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>
      <mask id="soft"><rect width="240" height="240" fill="url(#fade)"/></mask>
    </defs>
    <g mask="url(#soft)" opacity=".24">
      <path transform="translate(195 45)" d="${seals[id]}"/>
      <g transform="translate(240 0) scale(-1 1)">
        <path d="M0 89A89 89 0 0 0 89 0H86A86 86 0 0 1 0 86ZM0 19Q30 30 19 0Q42 42 0 19Z"/>
        <g fill="none" stroke="${ink}">
          <circle r="95"/><circle r="100" stroke-dasharray="2 5" stroke-width="3"/>
          <circle r="176" stroke-dasharray="1 7" stroke-width="2"/><circle r="202" opacity=".4"/>
        </g>
        ${rays}
        <path opacity=".65" d="M197 0l29-3 14 3-14 3ZM0 197l-3 29 3 14 3-14Z"/>
      </g>
    </g>
  </svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
