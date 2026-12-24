// Render the shared form against synthetic data. The fixture has no save transport.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path');
const root=path.resolve(__dirname,'../../voice-dashboard');
const fixture=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {bindStudio,installOrganizationTransport} from './src/marketing/organizationTransport';
import {RecordForm} from './src/enterpriseArchitecture/ProjectRecordList';
import {MeetingPresentation} from './src/enterpriseArchitecture/MeetingPresentation';
const grants=['Workspace','Presentation Designer','Meeting Presentation','Email Invitations'];
if (location.search.includes('guest')) grants.push('External Guests');
bindStudio({slug:'nitrasanata-dharma',actor:'fixture',display:'PT',grants});
installOrganizationTransport();
const root=createRoot(document.getElementById('root'));
function save(record){
  window.savedRecord=record;
  root.render(<MeetingPresentation meeting={record} projectName="PT" onClose={()=>{}}/>);
}
root.render(<RecordForm kind="meeting" owner="PIC" projectName="PT" initialDate="2030-01-01"
  initialStartTime="08:00" initialEndTime="09:00" onCancel={()=>{}} onSave={save}/>);
`;
(async()=>{
  const {build}=await import(path.join(root,'node_modules/vite/dist/node/index.js'));
  const entry=path.join(root,'meeting-test.tsx');
  const result=await build({root,configFile:false,envFile:false,logLevel:'error',
    define:{'import.meta.env.VITE_NATIVE_TENANT':'"nitrasanata-dharma"','import.meta.env.VITE_STUDIO_PRESENTATION_DESIGNER':'"YES_LOCAL_ONLY"'},
    plugins:[{name:'meeting-test',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?fixture:undefined}],
    build:{write:false,rollupOptions:{input:entry}}});
  const assets=new Map(result.output.map(file=>['/'+file.fileName,file]));
  const chunk=result.output.find(c=>c.isEntry);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const base='http://127.0.0.1:18094';
    const page=await browser.newPage({serviceWorkers:'block'});
    const ref={id:'0fa71bcf-a961-465d-956a-3898350e9d74',name:'Demo PT',version:1};
    const prefix='/voice-api/api/nd/native/nitrasanata-dharma/fixture/';
    const presentations=prefix+'enterprise-architecture/presentations';
    const unexpected=[];
    page.setDefaultTimeout(7500);
    page.on('pageerror',err=>console.error(err.message));
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()),file=assets.get(url.pathname);
      if(url.origin===base&&req.method()==='GET'){
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<div id="root"></div><script type="module" src="/'+chunk.fileName+'"></script>'});
        if(file)return route.fulfill({contentType:'application/javascript',body:file.code});
        if(url.pathname===prefix+'management/users')return route.fulfill({json:{success:true,items:[]}});
        if(url.pathname===presentations)return route.fulfill({json:{success:true,data:[{...ref,count:1,updated:new Date().toISOString()}]}});
        if(url.pathname===presentations+'/'+ref.id&&url.searchParams.get('meeting')&&url.searchParams.get('version')==='1')
          return route.fulfill({json:{success:true,data:{...ref,slides:[{name:'PT only',items:[]}]}}});
      }
      unexpected.push(req.method()+' '+url.pathname);
      return route.abort();
    });
    for(const guest of [false,true]){
      await page.goto(base+(guest?'/?scope=internal&guest':'/?scope=internal'));
      const submit=page.locator('.ea-meeting-wizard-footer button[type=submit]');
      await page.locator('[name=title]').fill('Demo PT');
      await submit.click();
      const send=page.locator('.ea-send-invite input');
      assert.equal(await send.isChecked(),false);
      for(const email of ['new@jec.co.id','guest@example.invalid']){
        await page.getByPlaceholder('Nama peserta',{exact:true}).fill('Guest');
        await page.getByPlaceholder('nama@perusahaan.com').fill(email);
        await page.getByText(/Tambah peserta luar/).first().click();
        assert.equal(await send.isEnabled(),guest||email.endsWith('@jec.co.id'));
      }
      if(!guest)continue;
      await send.check();
      await submit.click();
      await page.locator('.pd-link button').first().click();
      await page.locator('.pd-list .pd-primary').first().click();
      await submit.click();
      await submit.click();
      await submit.click();
      const prompt=page.locator('.ca-core-dialog');
      assert.match(await prompt.innerText(),/guest@example.invalid/);
      await page.keyboard.press('Escape');
      assert(!await page.evaluate(()=>window.savedRecord));
      await submit.click();
      await prompt.locator('.ca-dialog-primary').click();
      await page.locator('.pd-show .pd-foot').getByText(/PT only/).waitFor();
      const record=await page.evaluate(()=>window.savedRecord);
      assert.equal(record.inviteOnCreate,true);
      assert.deepEqual(record.presentationDeck,ref);
    }
    assert.deepEqual(unexpected,[]);
    console.log('PASS meeting wizard, external permission, cancel, confirmation, linked PT deck playback, no network sends');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
