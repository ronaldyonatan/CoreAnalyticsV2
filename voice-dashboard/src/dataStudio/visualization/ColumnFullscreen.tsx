import {useState, type ReactNode} from 'react';
import {Chart3DFullscreen} from '../chart3d/Chart3DFullscreen';
import {useTheme} from '../../theme/ThemeContext';
import {defaultChartProperties} from './chartTypes';
import type {ChartProperties, ChartResultRow} from './chartTypes';

export function ColumnFullscreen({rows,title,properties,close,children}:{rows:ChartResultRow[];title:string;properties?:ChartProperties;close:()=>void;children:ReactNode}) {
  const {isStaticTheme}=useTheme();
  const [three,setThree]=useState(!isStaticTheme && properties?.fullscreen3d!==false);
  const props={...defaultChartProperties(),...properties};
  return <div className="cl-column-fullscreen">
    {three && <strong className="cl-column-fullscreen-title">{title}{properties?.yAxisLabel && <span> ({properties.yAxisLabel})</span>}</strong>}
    <div className="cl-column-fullscreen-actions" role="group" aria-label="Mode tampilan">
      <button type="button" aria-pressed={!three} onClick={()=>setThree(false)}>2D</button>
      <button type="button" aria-pressed={three} onClick={()=>setThree(true)}>3D</button>
      <button type="button" aria-label={'Tutup '+title} onClick={close}>×</button>
    </div>
    {three ? <Chart3DFullscreen kind="column" rows={rows} title={title} height={Math.max(300,Math.floor(window.innerHeight*.78))} properties={props}/> :
      <div className="cl-panel cl-column cl-flat-full">{children}</div>}
  </div>;
}
