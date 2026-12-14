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
function Demo() {
  const [items, setItems] = useState(tasks);
  return <ProjectManagement year={2027} projects={[project]} actor={{id:'tester',name:'Test'}} kpis={[]} canEdit
    tasksByProject={{demo:items}} onTasksChange={(_,next)=>setItems(next)} onDock={fn=>fn()} />;
}
sessionStorage.setItem('coreanalytics:navigation:ea-projects:2027',JSON.stringify({userId:'tester',state:{projectId:'demo'}}));
sessionStorage.setItem('coreanalytics:navigation:ea-project:demo',JSON.stringify({userId:'tester',state:{tab:'tasks'}}));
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
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://fixture.test') return route.abort();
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
} finally { await browser.close(); }
