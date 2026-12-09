export const SECTIONS = [
  { id: 'home', label: 'Discover' },
  { id: 'platform', label: 'Platform', inNav: true },
  { id: 'capabilities', label: 'Capabilities' },
  { id: 'studio', label: 'Data Studio', inNav: true },
  { id: 'analytics', label: 'Analytics', inNav: true },
  { id: 'architecture', label: 'Enterprise Architecture', inNav: true },
  { id: 'themes', label: 'Themes', inNav: true },
  { id: 'intelligence', label: 'Voice', inNav: true },
  { id: 'security', label: 'Governance', inNav: true },
  { id: 'future', label: 'Roadmap', inNav: true },
  { id: 'contact', label: 'Get Started' },
] as const;

export type SectionId = typeof SECTIONS[number]['id'];

export function sectionFromHash(hash: string): SectionId | undefined {
  const anchor = hash.replace(/^#(?:ca-)?/, '');
  return SECTIONS.find(section => section.id === anchor)?.id;
}
