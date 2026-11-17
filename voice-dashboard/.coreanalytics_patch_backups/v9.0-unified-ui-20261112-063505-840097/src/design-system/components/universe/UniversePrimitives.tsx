import type { HTMLAttributes, ReactNode, TableHTMLAttributes } from 'react';
/** Shared structural primitives. Existing feature callbacks remain owned by their modules. */
export function UniverseHeader({children,className='',...props}:HTMLAttributes<HTMLElement>&{children:ReactNode}) {
  return <header {...props} data-universe-part="header" className={`universe-header ${className}`.trim()}>{children}</header>;
}
export function UniverseToolbar({children,className='',...props}:HTMLAttributes<HTMLDivElement>&{children:ReactNode}) {
  return <div {...props} data-universe-part="toolbar" className={`universe-toolbar ${className}`.trim()}>{children}</div>;
}
export function UniverseTable({children,className='',...props}:TableHTMLAttributes<HTMLTableElement>&{children:ReactNode}) {
  return <table {...props} data-universe-part="table" className={`universe-table ${className}`.trim()}>{children}</table>;
}
export function UniverseInspector({children,className='',...props}:HTMLAttributes<HTMLElement>&{children:ReactNode}) {
  return <aside {...props} data-universe-part="inspector" className={`universe-inspector ${className}`.trim()}>{children}</aside>;
}

/** Shared catalog row, form section, and compact menu for subsequent feature migration. */
export function UniverseCatalogRow({children,className='',...props}:HTMLAttributes<HTMLDivElement>&{children:ReactNode}) {
  return <div {...props} data-universe-part="catalog-row" className={`universe-catalog-row ${className}`.trim()}>{children}</div>;
}
export function UniverseFormSection({children,className='',...props}:HTMLAttributes<HTMLElement>&{children:ReactNode}) {
  return <section {...props} data-universe-part="form-section" className={`universe-form-section ${className}`.trim()}>{children}</section>;
}
export function UniverseQuickMenu({children,className='',...props}:HTMLAttributes<HTMLDivElement>&{children:ReactNode}) {
  return <div {...props} data-universe-part="quick-menu" className={`universe-quick-menu ${className}`.trim()}>{children}</div>;
}
