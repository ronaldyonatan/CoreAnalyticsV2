import {useState} from 'react';
import { periodSelection, validControl } from './templateControls';
import {currentMonth} from './monthFilter';
import type {SavedChart} from './visualization/chartTypes';
import type {FilterControl} from './dashboardPersistence';
import type {Selection} from './dashboardInteractions';

const labels = {month:'Bulan', year:'Tahun', healthcare:'Healthcare'};
const months = Array.from({length:12},(_,i)=>new Date(2000,i,1).toLocaleString('id-ID',{month:'long'}));

export function FilterPalette({charts, busy, onAdd}:{
  charts:SavedChart[]; busy:boolean; onAdd:(chart:string,control:FilterControl)=>void;
}) {
  const [dateSource,setDate] = useState('');
  const [clinicSource,setClinic] = useState('');
  const dates = charts.filter(c => validControl(c,'month'));
  const clinics = charts.filter(c => validControl(c,'healthcare'));
  const date = dates.find(c=>c.chart_id===dateSource) ?? dates.find(c=>c.config.properties?.dateMode==='month') ?? dates[0];
  const clinic = clinics.find(c=>c.chart_id===clinicSource) ?? clinics.find(c=>/healthcare|klinik|clinic/i.test(c.config.dimension)) ?? clinics[0];
  const source = (items:SavedChart[], current:SavedChart|undefined, change:(id:string)=>void, label:string) =>
    <select aria-label={label} disabled={!current || busy} value={current?.chart_id || ''} onChange={e=>change(e.target.value)}>
      {!current && <option>Belum ada sumber</option>}
      {items.map(c=><option key={c.chart_id} value={c.chart_id}>{c.name}</option>)}
    </select>;
  const tile = (control: FilterControl, chart?:SavedChart) =>
    <button type="button" className="dd-filter-chip" disabled={!chart || busy} draggable={!!chart && !busy}
      title={chart ? 'Tarik ke slot atau klik untuk menambahkan' : 'Buat filter di Chart Library terlebih dahulu'}
      onDragStart={e => {
        if (!chart) return;
        e.dataTransfer.setData('text/x-core-chart',chart.chart_id);
        e.dataTransfer.setData('text/x-core-control',control);
        e.dataTransfer.effectAllowed='copy';
      }} onClick={() => chart && onAdd(chart.chart_id,control)}>
      <span aria-hidden="true">⠿</span> {labels[control]}
    </button>;
  return <div className="dd-filter-palette">
    <strong>Filter interaktif</strong>
    <small>Pilih sumber lalu tarik ke slot HTML atau kanvas.</small>
    {source(dates,date,setDate,'Sumber bulan dan tahun')}
    <div>{tile('month',date)}{tile('year',date)}</div>
    {source(clinics,clinic,setClinic,'Sumber Healthcare')}
    <div>{tile('healthcare',clinic)}</div>
    {(!date || !clinic) && <small>Buat Filter Tanggal atau Dropdown di Chart Library untuk sumber yang belum tersedia.</small>}
  </div>;
}

export function PeriodFilter({id,control,selections,select}:{
  id:string;control?:FilterControl;selections:Selection[];select:(id:string,s:Selection|null)=>void;
}) {
  const selected=selections.find(s=>s.sourceCardId===id);
  const date=selected && 'from' in selected ? selected.from?.slice(0,7) ?? '' : '';
  const period=date || currentMonth();
  const year=Number(period.slice(0,4));
  return <div className="daily-period-control dd-period-control">
    {control === 'year' ? <select aria-label="Tahun" value={date.slice(0,4)}
      onChange={e=>select(id,periodSelection(id,e.target.value,true))}>
      <option value="">Tahun</option>
      {Array.from({length:101},(_,i)=>year+25-i).filter(y=>y>0 && y<9999).map(y=><option key={y} value={String(y).padStart(4,'0')}>{y}</option>)}
    </select> : control === 'month' ? <select aria-label="Bulan" value={date.slice(5)}
      onChange={e=>select(id,periodSelection(id,e.target.value && period.slice(0,5)+e.target.value))}>
      <option value="">Bulan</option>
      {months.map((name,i)=><option key={name} value={String(i+1).padStart(2,'0')}>{name}</option>)}
    </select> : <input type="month" aria-label="Bulan" min="0001-01" max="9999-11" value={date}
      onChange={e=>select(id,periodSelection(id,e.target.value))}/>}
  </div>;
}
