import { createPortal } from 'react-dom';
import { LoginAtmosphere } from '../LoginPortal';
import { ComponentStyles } from '../design-system/ComponentStyles';
import LobbyDashboardCatalog from './LobbyDashboardCatalog';
import FolderShell from './FolderShell';

type Props = { onClose: () => void; onEdit?: (id: string, native?: boolean) => void; legacy:{id:string;label:string}[]; onOpenLegacy:(id:string)=>void; canStudio:boolean; origin?:DOMRect | null; userId?:string };
export default function DashboardFolder({onClose,onEdit,legacy,onOpenLegacy,canStudio,origin,userId}:Props) {
  return createPortal(<section className="studio-workspace is-full-page lobby-folder-workspace"><ComponentStyles name="login-gateway"/><main className="studio-content" aria-hidden="true"><LoginAtmosphere paused motionRate={0.75}/></main><FolderShell title="Dashboards" glyph="▦" onClose={onClose} origin={origin}><LobbyDashboardCatalog userId={userId} onEdit={onEdit} legacy={legacy} onOpenLegacy={onOpenLegacy} canStudio={canStudio}/></FolderShell></section>,document.body);
}
