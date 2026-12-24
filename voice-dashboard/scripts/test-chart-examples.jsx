import React from 'react'
import {createRoot} from 'react-dom/client'
import {ThemeProvider} from '../src/theme/ThemeContext'
import ChartLibrary from '../src/dataStudio/ChartLibrary'
import {CHART_KINDS} from '../src/dataStudio/visualization/chartTypes'
import {parts} from '../src/dataStudio/executiveModel'

const wait=()=>new Promise(resolve=>setTimeout(resolve,80))
const el=s=>document.querySelector(s)
const all=s=>Array.from(document.querySelectorAll(s))
const button=text=>all('button').find(b=>b.textContent.includes(text))
const assert=(ok,msg)=>{if(!ok)throw Error(msg)}
let writes=0
window.fetch=async (url,options)=>{
  if(options?.method && options.method!=='GET')writes++
  let data=[]
  if(url.endsWith('/datasets'))data=[{dataset_id:'demo',dataset_name:'Fixture',access_mode:'DIRECT'}]
  if(url.endsWith('/preview'))data={columns:[{name:'Division',type:'varchar'},{name:'Indicator',type:'varchar'},{name:'Score',type:'int'}]}
  if(url.endsWith('/query'))data={columns:[],rows:[{dimension:'Team',series:'Productivity',value:5}],truncated:false,is_sample:false}
  return Response.json({success:true,data})
}
async function run(){
  createRoot(el('#root')).render(<ThemeProvider><ChartLibrary/></ThemeProvider>)
  await wait()
  button('+ Chart baru').click()
  await wait()
  async function check(b){
    const name=b.title||b.textContent
    b.click()
    await wait()
    const canvas=el('.ca-chart-preview-container')
    assert(b.getAttribute('aria-pressed')==='true','Unselected '+name)
    assert(!el('.ca-chart-settings-overlay')&&canvas?.firstElementChild&&!canvas.querySelector('.chart-empty,.cl-panel-empty'),'No preview '+name+' '+canvas?.textContent)
    assert(el('.ca-chart-plot-heading').textContent.includes('DATA CONTOH')&&button('Simpan chart').disabled,'Unsafe example '+name)
  }
  el('.ek-picker summary').click()
  await wait()
  const options=all('.ek-picker button')
  assert(options.length===Object.keys(parts).length,'Unexpected bundle')
  for(const b of options){
    await check(b)
    const kind=el('.ca-chart-canvas .ekpi')?.dataset.component
    assert(kind&&parts[kind]===b.querySelector('strong').textContent,'Wrong component '+kind)
  }
  for(const b of all('.ca-chart-type-group-toggle[aria-expanded=false]'))b.click()
  await wait()
  const kinds=all('.ca-chart-type-option')
  assert(kinds.length===CHART_KINDS.length,'Missing chart '+kinds.length)
  for(const b of kinds)await check(b)
  assert(!writes,'Unexpected query or save')
  await check(options[1])
  const select=async (selector,value)=>{
    const field=el(selector)
    field.value=value
    field.dispatchEvent(new Event('change',{bubbles:true}))
    await wait()
  }
  await select('.ca-chart-dataset-picker select','demo')
  await select('select[aria-label=Dimension]','Division')
  await select('select[aria-label=Measure]','Score')
  assert(el('.ca-chart-plot-heading').textContent.includes('DATA CONTOH')&&writes===1,'Query before KPI mapping')
  await select('select[aria-label=Series]','Indicator')
  await new Promise(resolve=>setTimeout(resolve,700))
  assert(el('.ek-orb')?.textContent.includes('100%')&&!button('Simpan chart').disabled&&!el('.ca-chart-plot-heading').textContent.includes('DATA CONTOH'),'Expected aggregate after mapping')
  assert(writes===2,'Expected only metadata and aggregate requests')
}
run().then(()=>el('output').textContent='PASS').catch(e=>el('output').textContent=String(e))
