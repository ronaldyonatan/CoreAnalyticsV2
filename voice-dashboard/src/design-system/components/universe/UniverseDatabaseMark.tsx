import type { CSSProperties } from 'react';
/** Shared dataset-accurate source mark, reused across Catalog and Connections. */
export function UniverseDatabaseSourceIcon({ type }: { type: string }) {
  const normalized = type.trim().toLowerCase();
  // Original, brand-inspired vector marks; no remote assets or network requests.
  if (normalized === 'rest' || normalized === 'odata') return <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke={normalized==='rest'?'#8A79D6':'#D98736'} strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><circle cx="16" cy="16" r="12"/><path d="M4 16h24M16 4c-8 8-8 16 0 24M16 4c8 8 8 16 0 24"/></svg>;
  if (normalized === 'google_sheets' || normalized === 'excel' || normalized === 'csv') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="3" width="20" height="26" rx="3" fill="#218C57"/><path d="M10 12h12v12H10zM10 18h12M16 12v12" fill="none" stroke="white" strokeWidth="1.5"/></svg>;
  if (normalized === 'azure_blob' || normalized === 'amazon_s3') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 10h22l-3 17H8z" fill={normalized==='azure_blob'?'#0078D4':'#569A31'}/><ellipse cx="16" cy="10" rx="11" ry="5" fill={normalized==='azure_blob'?'#50C7F5':'#89BC63'}/><path d="M10 17h12M10 21h12" stroke="white" strokeWidth="1.5"/></svg>;
  if (normalized === 'sftp') return <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="#D77CA0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9h10l3 3h13v15H3zM9 18h14m-4-4 4 4-4 4"/></svg>;
  if (normalized === 'oracle') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="8" width="26" height="16" rx="8" fill="none" stroke="#E3342F" strokeWidth="4"/></svg>;
  if (normalized === 'mongodb') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path d="M16 2C13 8 5 12 9 21c2 4 5 6 7 7 3-2 7-5 8-10 1-6-5-11-8-16Z" fill="#13AA52"/><path d="M16 10v20" stroke="#86D6A3" strokeWidth="1.5"/></svg>;
  if (normalized === 'snowflake') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><g stroke="#29B5E8" strokeWidth="3" strokeLinecap="round"><path d="M16 3v26M5 9l22 14M5 23 27 9M11 6l5 5 5-5M11 26l5-5 5 5"/></g></svg>;
  if (normalized === 'redshift') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="6" fill="#8055BD"/><g fill="#DCCAFB"><rect x="7" y="15" width="5" height="10" rx="1"/><rect x="14" y="10" width="5" height="15" rx="1"/><rect x="21" y="6" width="5" height="19" rx="1"/></g></svg>;
  if (normalized === 'bigquery') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path fill="#4285F4" d="M9 3h14l7 13-7 13H9L2 16z"/><circle cx="14.5" cy="14.5" r="7" fill="none" stroke="white" strokeWidth="2"/><path d="m19.5 19.5 5 5M11 17v-4m3 4V10m3 7v-5" stroke="white" strokeWidth="1.8" strokeLinecap="round"/></svg>;
  if (normalized === 'azure_sql') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path fill="#0078D4" d="M7 8c0-3 4-5 9-5s9 2 9 5v16c0 3-4 5-9 5s-9-2-9-5z"/><ellipse cx="16" cy="8" rx="9" ry="5" fill="#50C7F5"/><path d="M7 16c0 3 4 5 9 5s9-2 9-5" fill="none" stroke="#9BE2FF" strokeWidth="1.4"/><text x="16" y="17" textAnchor="middle" fontSize="8" fontWeight="800" fill="white">SQL</text></svg>;
  if (normalized === 'mysql') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path d="M3 7c5-3 10-2 13 2 4 1 8 5 10 10l4 5-6-2-3 4-1-7c-4-2-6-5-8-8-3-1-5 0-9-4Z" fill="#1685A7"/><path d="M16 14c-4 1-6 4-7 7 4 0 7-1 10-3" fill="#1685A7"/><circle cx="12" cy="9" r="1" fill="white"/><path d="M4 27h12" stroke="#E69B35" strokeWidth="2" strokeLinecap="round"/></svg>;
  if (normalized === 'mariadb') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path d="M3 23c5 0 7-4 9-9 2-5 6-8 11-7l5 3-4 3c-2 1-2 4-3 7-2 5-8 7-14 6l-4 2z" fill="#B68B6D"/><path d="M13 21c2 4 6 5 10 4-1-3-3-5-6-6" fill="#815B45"/><circle cx="23" cy="10" r="1" fill="#302822"/><path d="m26 13 4 1m-4 1 3 2" stroke="#B68B6D" strokeWidth="1.2" strokeLinecap="round"/></svg>;
  if (normalized === 'typesense') return <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="7" fill="#7058CE"/><path d="M8 10h13M14.5 10v12" stroke="white" strokeWidth="3" strokeLinecap="round"/><circle cx="23" cy="21" r="3" fill="none" stroke="#DCD5FF" strokeWidth="1.7"/><path d="m25 23 3 3" stroke="#DCD5FF" strokeWidth="1.7" strokeLinecap="round"/></svg>;
  if (normalized === 'postgresql' || normalized === 'postgres') {
    // Distinct elephant-inspired silhouette, not a copied brand asset.
    return <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 11V7a8 8 0 0 1 16 0v7c0 2-1 3-3 3h-2"/><path d="M8 13v5c0 2 1 3 3 3s3-1 3-3v-7"/><path d="M14 15c2 0 3 1 3 3M6 8h.01M18 8h.01"/><path d="M4 14c-2 0-2 3 0 4h3"/></svg>;
  }
  if (normalized === 'sqlserver' || normalized === 'sql_server' || normalized === 'mssql') {
    // SQL Server-inspired red ribbon mark. Original artwork, not an official Microsoft brand asset.
    return <svg width="25" height="25" viewBox="0 0 32 32" fill="none" aria-hidden="true" role="img">
      <path d="M5 9.2C10.5 3.2 20.7 3.4 27.5 8.3C22 7.3 17.2 8.4 12.6 11.2L6.4 15.1C5.2 13.3 4.8 11.5 5 9.2Z" fill="#E74856"/>
      <path d="M27.5 8.3C28.8 10.4 28.5 13.1 26.2 15.6C23.8 18.3 20.6 19.5 16.4 21.3C12.7 22.9 9.4 24.8 7.5 27.5C5.9 25.7 5.4 23.4 6.3 21.2C7.3 18.8 10.2 16.7 14.2 14.8C19.4 12.3 23.6 10.8 27.5 8.3Z" fill="#D62D3C"/>
      <path d="M7.5 27.5C13.2 29.5 22.1 27.7 26.6 22.8C27.4 21.9 27.9 20.9 28.1 19.8C24.5 22.5 20.1 23.8 15.4 25.4C12.4 26.4 9.9 27.1 7.5 27.5Z" fill="#A91D2B"/>
      <path d="M6.4 15.1C7.6 17 9.3 18.1 11.4 18.7C9.1 20.2 7.2 21.9 6.3 23.9C4.1 21.5 3.8 18.2 6.4 15.1Z" fill="#F16A73"/>
    </svg>;
  }
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/><path d="M16 10l3-3m-3 0h3v3"/></svg>;
}
export function UniverseDatabaseMark({type,title}:{type:string;title?:string}) {
 const style: CSSProperties = {
   display:'inline-flex',alignItems:'center',justifyContent:'center',width:35,height:35,flexShrink:0,
   borderRadius:11,color:'var(--studio-info, var(--color-info, #35b8e6))',
   background:'color-mix(in srgb, var(--studio-info, var(--color-info, #35b8e6)) 12%, transparent)',
   border:'1px solid color-mix(in srgb, currentColor 20%, transparent)'
 };
 return <span className="universe-database-mark" title={title || type} style={style}>
   <UniverseDatabaseSourceIcon type={type}/>
 </span>;
}
