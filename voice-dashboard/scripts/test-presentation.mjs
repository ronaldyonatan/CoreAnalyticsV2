// Offline layout checks against the built styles and real landing components.
import { build } from 'vite';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const entry = join(root,'scripts','presentation-fixture.jsx');
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ThemeProvider } from '../src/theme/ThemeContext';
import { ComponentStyles } from '../src/design-system/ComponentStyles';
import AppReleaseNotes from '../src/components/AppReleaseNotes';
import VenusAtmosphere from '../src/theme/VenusAtmosphere';
import WorkspaceStarField from '../src/theme/WorkspaceStarField';
import Login from '../src/LoginPortal';
import Lobby from '../src/lobby/Lobby';
import Studio from '../src/dataStudio/DataStudioWorkspace';
import EA from '../src/enterpriseArchitecture/EnterpriseArchitecture';
import { VoiceControlContext } from '../src/components/VoiceCommandToggle';
import { setAppLanguage } from '../src/onboarding/spotlightLanguage';

const params=new URLSearchParams(location.search);
const theme=params.get('theme');
localStorage.setItem('coreanalytics-theme',theme);
localStorage.setItem('core_login_onboarding_v1','done');
localStorage.setItem('core_studio_onboarding_v1_example','done');
setAppLanguage(params.get('lang')||'en');
window.fetch=async()=>Response.json({state:null,revision:0,canEdit:true});
const noop=()=>{};
const screens={
  studio:<Studio inUniverse tourUserId="example" onExit={noop}/>,
  lobby:<Lobby canStudio name="Demo User" authorizedRoutes={[]} onArchitecture={noop} onDashboards={noop} onGroups={noop} onUsers={noop} onTour={noop} onStudio={noop} onLogout={noop}/>,
  ea:<EA onExit={noop}/>, login:<Login/>,
};
const app=createRoot(document.getElementById('root'),{onUncaughtError:error=>parent.postMessage({error:String(error)},'*')});
const wait=()=>new Promise(done=>setTimeout(done,95));
const selectors={
  studio:'.studio-content,.studio-workspace-header,.studio-command-heading h1,.studio-orb-area,.studio-login-core .login-solaris-core-shell,.studio-command-card,.studio-command-card-copy strong,.studio-network',
  lobby:'.studio-content,.lobby-command-tools,.studio-command-heading h1,.studio-orb-area,.studio-login-core .login-solaris-core-shell,.studio-command-card,.studio-command-card-copy strong,.studio-network',
  ea:'.ea-main,.ea-toolbar,.ea-intro h1,.ea-atlas,.ea-orb,.ea-theme-orb .login-solaris-core-shell,.ea-node,.ea-node strong,.ea-atlas-footer',
  login:'.login-main-layout,.login-top-hud,.login-left-content,.login-hud-surface,.login-core-layer .login-solaris-core-shell,.login-brand-logo,.login-hud-surface button,.login-hud-surface input',
};
const measure=s=>{
  const rect=s.getBoundingClientRect();
  return [rect.x,rect.y,rect.width,rect.height,s.scrollHeight-s.clientHeight,s.scrollWidth-s.clientWidth].map(v=>Math.round(v*10)/10);
};
async function run(){
  const result={};
  for(const name of params.get('pages').split(',')){
    const item=screens[name];
    flushSync(()=>app.render(<ThemeProvider>
      <VoiceControlContext.Provider value={{isEnabled:true,coraWake:'idle',toggleListening:noop}}>
        {name==='login'?item:<div className="core-universe-scene">
          <ComponentStyles name="login-gateway"/>
          {theme==='solaris' && <div className="core-shared-universe-atmosphere">
            <div className="core-shared-sky-layer"><VenusAtmosphere/></div>
            <WorkspaceStarField/>
          </div>}
          {item}
          <AppReleaseNotes workspace/>
        </div>}
      </VoiceControlContext.Provider>
    </ThemeProvider>));
    await wait();
    const boxes={};
    for(const selector of selectors[name].split(',')){
      const nodes=Array.from(document.querySelectorAll(selector)).filter(n=>n.getBoundingClientRect().width);
      nodes.forEach((node,i)=>{boxes[selector+' '+i]=measure(node)});
    }
    if(innerWidth>1080){
      for(const node of document.querySelectorAll('.studio-command-card:enabled,.ea-node:enabled,[data-tour="login-auth-modes"] button')){
        const rect=node.getBoundingClientRect();
        const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        if(!node.contains(hit))throw Error('Control covered on '+name+' '+node.textContent);
      }
      if(name==='ea'){
        const badge=document.querySelector('.ds-release-badge--workspace').getBoundingClientRect();
        const summary=document.querySelector('.ea-next p').getBoundingClientRect();
        if(badge.top<summary.bottom && badge.right>summary.left)throw Error('Version overlaps EA summary');
      }
      const otherCore=document.querySelector('.login-static-core,.jec-brand-orb,.aurora-orb-shell');
      if(otherCore)boxes.orb=measure(otherCore);
    }
    if(name==='login' && params.get('pages').includes(',')){
      document.querySelectorAll('[data-tour="login-auth-modes"] button')[1].click();
      await wait();
      boxes.manual=measure(document.querySelector('[data-tour="login-manual-form"] button[type="submit"]'));
    }
    result[name]=boxes;
  }
  parent.postMessage({result},'*');
}
run().catch(error=>parent.postMessage({error:String(error)},'*'));
`;
const [bundle] = await build({root,configFile:false,logLevel:'error',define:{
  'process.env.NODE_ENV':'"production"',
  'import.meta.env.VITE_STUDIO_HISTORICAL_VALIDATION':'"YES_LOCAL_ONLY"',
},plugins:[{
  name:'presentation',enforce:'pre', resolveId(id){if(id===entry)return id;}, load(id){if(id===entry)return fixture;},
}],build:{write:false,lib:{entry,name:'PresentationTest',formats:['iife']}}});
const dir=await mkdtemp(join(tmpdir(),'core-present-'));
const chrome=process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const shots=process.env.LAYOUT_SHOTS;
try{
  const assets=join(root,'dist/assets');
  const files=(await readdir(assets)).filter(f=>/^(App|index|EaFolderHeader)-.*\.css$/.test(f)).sort().reverse();
  if(files.length<2)throw Error('Build the dashboard first');
  const styles=await Promise.all(files.map(f=>readFile(join(assets,f),'utf8')));
  await writeFile(join(dir,'style.css'),styles.join('\n')+'\nhtml *{transition:none!important;animation:none!important}');
  await writeFile(join(dir,'script.js'),bundle.output.find(f=>f.type==='chunk').code);
  await writeFile(join(dir,'fixture.html'),`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><div id="root"></div>
  <script>window.onerror=m=>parent.postMessage({error:m},'*')</script><script src="script.js"></script>`);
  async function check(width,height,pages='studio,lobby,ea,login',theme='solaris',lang='en'){
    const tag=[width,height,pages,theme,lang].join('-');
    const file=join(dir,tag+'.html');
    await writeFile(file,`<!doctype html><body style="margin:0"><output hidden>no result</output>
    <script>window.onmessage=e=>document.querySelector('output').textContent=JSON.stringify(e.data)</script>
    <iframe style="display:block;border:0" width="${width}" height="${height}" src="fixture.html?pages=${pages}&amp;theme=${theme}&amp;lang=${lang}"></iframe>`);
    const args=['--headless','--no-first-run','--disable-background-networking','--disable-gpu','--no-default-browser-check','--user-data-dir='+join(dir,tag),'--virtual-time-budget=1800','--window-size='+width+','+height,'--dump-dom'];
    if(shots && !pages.includes(','))args.push('--screenshot='+join(shots,tag+'.png'));
    const {stdout}=await promisify(execFile)(chrome,[...args,pathToFileURL(file).href],{timeout:40000,maxBuffer:1024*1024});
    const raw=stdout.match(/<output hidden[^>]*>([^<]*)<\/output>/)?.[1];
    if(!raw?.startsWith('{'))throw Error(tag+' '+raw);
    const {result,error}=JSON.parse(raw);
    if(error)throw Error(tag+' '+error);
    if(shots)await writeFile(join(shots,tag+'.json'),JSON.stringify(result,null,2));
    return result;
  }
  function verify(boxes,reference,width,height){
    for(const [page,elements] of Object.entries(reference)){
      const [w,h]=page==='ea'?[1440,848]:[1346,720];
      const scale=Math.min(width/w,height/h)/Math.min(1346/w,720/h);
      const marker=page==='ea'?'.ea-node':'.studio-command-card';
      if(page!=='login')assert.equal(Object.keys(elements).filter(k=>k.split(' ').length===2 && k.startsWith(marker+' ')).length,7,page);
      for(const [selector,base] of Object.entries(elements)){
        const tag=[width,height,page,selector].join(' ');
        const rect=boxes[page][selector];
        assert.ok(rect,tag);
        const [x,y,bw,bh]=rect;
        assert.ok(x>=-1 && y>=-1 && x+bw<=width+1 && y+bh<=height+1,tag+' clipped '+rect);
        // Compare positions relative to the center, allowing for font hinting and rounding.
        const expected=[(base[0]-673)*scale+width/2,(base[1]-360)*scale+height/2,base[2]*scale,base[3]*scale];
        expected.forEach((value,i)=>assert.ok(Math.abs(value-rect[i])<5*scale+1,tag+' shifted '+rect+' expected '+expected));
      }
    }
    console.log('PASS desktop',width,height);
  }
  const reference=await check(1346,720);
  verify(reference,reference,1346,720);
  for(const [w,h] of [[1920,1080],[3840,2160],[3440,1440],[1280,800],[1100,768]]){
    verify(await check(w,h),reference,w,h);
  }
  for(const theme of ['jec-skywave','quartz','jec-horizon']){
    const translated=await check(1346,720,undefined,theme,'id');
    verify(await check(2560,1440,undefined,theme,'id'),translated,2560,1440);
  }
  const mobile=await check(390,844);
  for(const page of ['studio','lobby']){
    assert.equal(mobile[page]['.studio-content 0'][2],390);
    assert.ok(mobile[page]['.studio-command-card 0'][1]>mobile[page]['.studio-orb-area 0'][1]);
    assert.ok(mobile[page]['.studio-command-card 1'][1]>mobile[page]['.studio-command-card 0'][1]);
  }
  assert.equal(mobile.ea['.ea-main 0'][2],390);
  assert.equal(mobile.login['.login-main-layout 0'][2],390);
  console.log('PASS mobile');
  if(shots)for(const page of ['studio','lobby','ea','login'])await check(1920,1080,page);
} finally { await rm(dir,{recursive:true,force:true,maxRetries:3}); }
