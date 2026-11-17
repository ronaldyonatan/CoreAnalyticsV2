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
