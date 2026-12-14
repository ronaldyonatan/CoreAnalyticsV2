// Run from voice-dashboard with Playwright available on NODE_PATH. No API or database.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const input = process.cwd() + '/test-subtask.jsx';
const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './src/enterpriseArchitecture/enterpriseArchitecture.css';
import { ProjectManagement } from './src/enterpriseArchitecture/ProjectManagement';
const project = {id:'demo', name:'Demo', year:2027, roles:[], budget:[], source:'independent', pic:'Test'};
const common = {description:'', pic:'Test', status:'todo', progress:0, startDate:'2027-01-01', endDate:'2027-12-31'};
const tasks = [
  {...common, id:'parent', name:'Master', parentId:null, division:'Procurement'},
  {...common, id:'child', name:'Konversi', parentId:'parent', division:'IT'},
  {...common, id:'next', name:'Satuan', parentId:null, division:'IT'},
];
const people=['Nina','Andi','Ayu','Ari','Lina'].map(name=>({name,email:name+'@example.test'}));
const meeting = {id:'meet',kind:'meeting',title:'Penetapan Margin Harga Jual dan Sistem Konsinyasi', category:'Kickoff', date:'2026-12-11',owner:'Nina',room:'Nexus 1',startTime:'10:00',endTime:'11:00',status:'Selesai',
  invitees:people, inviteOnCreate:true, participants:'Tim logistik', notes:'Ringkasan rapat', followUp:'Tindak lanjut lama',
  actionItems:[{id:'a',picUserId:'tester',picName:'Andi',description:'Konfirmasi harga',status:'pending'},
    ...Array.from({length:12},(_,i)=>({id:'b'+i,description:'Catatan tambahan '+i,status:'pending'}))],
  presentationText:'Harga jual',presentationHtml:'<p>Harga jual</p>'};
function Demo() {
  const [records,setRecords] = useState([meeting,
    {...meeting,id:'other',title:'Evaluasi harga',presentationText:'',presentationHtml:'',invitees:[],actionItems:[]},
    {...meeting,id:'third',title:'Pemeriksaan data pengadaan dan master barang',invitees:people.slice(0,2),actionItems:[]}
  ]);
  const approve=async (projectId,meetingId,actionId)=>{
    setRecords(prev=>prev.map(r=>r.id===meetingId?{...r,actionItems:r.actionItems.map(a=>a.id===actionId?{...a,status:'approved'}:a)}:r));
    return 'created';
  };
  const [items, setItems] = useState(tasks);
  return <ProjectManagement year={2027} projects={[project]} actor={{id:'tester',name:'Test'}} kpis={[]} canEdit
    workspaceByProject={{demo:{records}}} approvalReady onApproveAction={approve} tasksByProject={{demo:items}} onTasksChange={(_,next)=>setItems(next)} onDock={fn=>fn()} />;
}
sessionStorage.setItem('coreanalytics:navigation:ea-projects:2027',JSON.stringify({userId:'tester',state:{projectId:'demo'}}));
if (!sessionStorage.getItem('coreanalytics:navigation:ea-project:demo')) sessionStorage.setItem('coreanalytics:navigation:ea-project:demo',JSON.stringify({userId:'tester',state:{tab:'tasks'}}));
createRoot(document.getElementById('root')).render(<Demo/>);
`;
const { output } = await build({
  logLevel:'error', publicDir:false,
  plugins:[{ name:'subtask-fixture', resolveId(id) { if (id === input) return id; }, load(id) { if (id === input) return fixture; } }],
  build:{ write:false, rollupOptions:{ input, output:{ entryFileNames:'entry.js' } } },
});
const styles = output.filter(f => f.fileName.endsWith('.css')).map(f => '<link rel="stylesheet" href="/'+f.fileName+'">').join('');
const browser = await chromium.launch({ executablePath:process.env.CHROME_BIN, headless:true });
try {
  const page = await browser.newPage({viewport:{width:1280,height:820}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(3500);
  let invitationRequests = 0;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://fixture.test') return route.abort();
    if (url.pathname.endsWith('/meeting-invitations')) {
      invitationRequests++;
      return route.fulfill({json:{items:[{email:'nina@example.test',state:'sent'}]}});
    }
    if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:
      '<!doctype html><meta charset="utf-8">'+styles+'<style>*{box-sizing:border-box}body{font:16px system-ui}</style><div class="ea-shell"><div class="ea-main" id="root"></div></div><script type="module" src="/entry.js"></script>'});
    const chunk = output.find(f => f.fileName === url.pathname.slice(1));
    if (!chunk) return route.abort();
    return route.fulfill({contentType:chunk.type === 'chunk' ? 'text/javascript' : 'text/css',body:chunk.code ?? chunk.source});
  });
  const dialog = page.locator('dialog.ea-pm-drawer[open]');
  const select = page.locator('.ea-project-task-controls select');
  const row = name => page.locator('.ea-project-tasks .ea-pm-item-name').getByText(name, {exact:true});
  const button = name => dialog.getByRole('button', { name, exact:true });
  const edit = async name => {
    await dialog.locator('input[name=name]').fill(name);
    await button('Simpan subtask').click();
  };
  for (const motion of ['no-preference', 'reduce']) {
    await page.emulateMedia({reducedMotion:motion});
    await page.goto('https://fixture.test/');
    await select.selectOption('it');
    await row('Konversi').click();
    await edit('Konversi baru');
    await row('Konversi baru').waitFor();
    assert.equal(await dialog.count(), 0, 'Save from timeline must release the modal');
    await row('Satuan').click();
    await button('Batal').click();
    await dialog.waitFor({state:'detached'});
    assert.equal(await select.inputValue(),'it');
    await select.selectOption('');
    await row('Master').click();
    await dialog.locator('.ea-pm-drawer-task-list button').filter({hasText:'Konversi baru'}).click();
    await edit('Revisi');
    await dialog.locator('.ea-pm-drawer-task-list button').filter({hasText:'Revisi'}).click();
    await edit('Final');
    await button('Simpan task').click();
    await dialog.waitFor({state:'detached'});
    await row('Final').click();
    await button('Batal').click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    console.log('Subtask save, parent, repeated edit, timeline and division OK', motion);
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.getByRole('button',{name:'Meeting & Updates',exact:true}).click();
  const rows = page.locator('.ea-meeting-row');
  const first = rows.first();
  assert.equal(await rows.count(),3);
  assert.equal(invitationRequests,0);
  assert.match(await first.innerText(),/Nina, Andi, Ayu/);
  assert.match(await first.innerText(),/\+2 lainnya/);
  assert.match(await rows.nth(1).innerText(), /Tim logistik/);
  assert.equal(await rows.nth(1).getByText('▷ Presentasikan').isDisabled(),true);
  assert.equal(await page.getByText('Ringkasan rapat').count(),0);
  if(process.env.EA_SHOTS) await page.screenshot({path:process.env.EA_SHOTS+'/rows.png'});
  await first.getByText('Lihat detail').click();
  await dialog.getByText('Ringkasan rapat').waitFor();
  await dialog.getByText(/Diterima server email/).waitFor();
  assert.equal(invitationRequests,1);
  assert.match(await dialog.innerText(),/Nexus 1/);
  await dialog.evaluate(async el=>{ await Promise.all(el.getAnimations().map(a=>a.finished)); });
  if(process.env.EA_SHOTS) await page.screenshot({path:process.env.EA_SHOTS+'/detail.png'});
  const box = await dialog.boundingBox();
  assert.ok(Math.abs(box.x+box.width/2-640)<2 && Math.abs(box.y+box.height/2-410)<2);
  await page.reload();
  await dialog.getByText('Ringkasan rapat').waitFor();
  await button('Setujui & buat task').click();
  await dialog.getByText(/Disetujui · task terhubung/).waitFor();
  await button('Tutup').click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await first.getByText('Hapus').isDisabled(),true);
  await first.getByText('▷ Presentasikan').click();
  await page.getByRole('button',{name:'Berikutnya →'}).click();
  await page.locator('.ea-narrative-document').getByText('Harga jual').waitFor();
  await page.getByText('Tutup presentasi ×').click();
  await page.locator('dialog.ea-rkat-slideshow').waitFor({state:'detached'});
  await page.setViewportSize({width:390,height:820});
  if(process.env.EA_SHOTS) await page.screenshot({path:process.env.EA_SHOTS+'/rows-mobile.png'});
  assert.equal(await rows.evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth)),true);
  await rows.nth(1).getByText('Edit').click();
  await dialog.getByText('Edit meeting / update',{exact:false}).first().waitFor();
  await button('Tutup').click();
  await dialog.waitFor({state:'detached'});
  await rows.nth(1).getByText('Hapus').click();
  await page.getByText('Batal',{exact:true}).click();
  assert.deepEqual(errors,[]);
  console.log('Meeting list, details, approval, presentation, edit and delete prompt OK');
} finally { await browser.close(); }
