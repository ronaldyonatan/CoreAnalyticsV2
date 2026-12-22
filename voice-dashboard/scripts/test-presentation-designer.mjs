import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import net from 'node:net';

const exec=promisify(execFile);
const chrome=process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const probe=net.createServer();
await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
const port=probe.address().port;
await new Promise(resolve=>probe.close(resolve));
const directory=await mkdtemp(join(tmpdir(),'presentation-'));
process.env.VITE_STUDIO_PRESENTATION_DESIGNER='YES_LOCAL_ONLY';
process.env.VITE_STUDIO_LINEAGE='YES_LOCAL_ONLY';
process.env.VITE_DATA_ALERTS='YES_LOCAL_ONLY';
process.env.VITE_STUDIO_ANALYZE='YES_LOCAL_ONLY';
process.env.VITE_STUDIO_HEALTH_CENTER='YES_LOCAL_ONLY';
for(const key of ['NATIVE_CONNECTIONS_TRIAL','NATIVE_PIPELINE_DIRECT','NATIVE_PIPELINE_DRAFTS','NATIVE_PIPELINE_RUNTIME','NATIVE_SCHEDULER'])process.env['VITE_STUDIO_'+key]='YES_LOCAL_ONLY';
process.env.VITE_STUDIO_PROVIDER='postgres';
process.env.VITE_STUDIO_HISTORICAL_VALIDATION='YES_LOCAL_ONLY';
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{
  cwd:resolve(import.meta.dirname,'..'),stdio:['ignore','pipe','pipe']});
let diagnostics='';vite.stdout.on('data',chunk=>diagnostics+=chunk);vite.stderr.on('data',chunk=>diagnostics+=chunk);
try {
  for(let i=0;i<100;i++){
    if(vite.exitCode!==null)throw Error('Vite did not start');
    if(diagnostics.includes('Local:'))break;
    await new Promise(resolve=>setTimeout(resolve,100));
    if(i===99)throw Error('Vite startup timeout');
  }
  const notificationsOnly=process.argv[2]==='--notifications';
  const shot=notificationsOnly?undefined:process.argv[2];
  if(shot&&!['alerts','telegram','lineage-full','lineage-large-folded','lineage-large','lineage','connections','transfer','workspace','task','sheet','pivot','comparison','analysis-chart','analyze-full','catalog','duplicates','healthall','health','edit','overview','play','meeting'].includes(shot))throw Error('Unknown test view');
  const {stdout}=await exec(chrome,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--no-default-browser-check','--no-proxy-server',`--user-data-dir=${directory}`,'--virtual-time-budget=200000',
    '--force-prefers-reduced-motion',
    '--window-size=1440,900',shot?'--screenshot=/private/tmp/ca-pd-'+shot+'.png':'--dump-dom',`http://127.0.0.1:${port}/scripts/test-presentation-designer.html${notificationsOnly?'?notifications':shot?"?"+shot:""}`],{timeout:60000,maxBuffer:8*1024*1024});
  if(!shot){
  const match=stdout.match(/<pre id="browser-result">([^<]*)<\/pre>/);
  if(match?.[1]!=='PASS presentation')throw Error(match?.[1] || 'Browser result missing');
  console.log(match[1]);
  }
} finally {
  vite.kill('SIGTERM');
  await rm(directory,{recursive:true,force:true,maxRetries:3});
}
