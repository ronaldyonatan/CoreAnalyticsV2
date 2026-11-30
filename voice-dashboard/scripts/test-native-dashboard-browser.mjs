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
const directory=await mkdtemp(join(tmpdir(),'c1-dashboard-browser-'));
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],{
  cwd:resolve(import.meta.dirname,'..'),env:{...process.env,VITE_STUDIO_NATIVE_DASHBOARD_DRAFTS:'YES_LOCAL_ONLY'},stdio:['ignore','pipe','pipe']});
let diagnostics='';vite.stdout.on('data',chunk=>diagnostics+=chunk);vite.stderr.on('data',chunk=>diagnostics+=chunk);
try {
  for(let i=0;i<100;i++){
    if(vite.exitCode!==null)throw Error('Vite did not start');
    if(diagnostics.includes('Local:'))break;
    await new Promise(resolve=>setTimeout(resolve,100));
    if(i===99)throw Error('Vite startup timeout');
  }
  const {stdout}=await exec(chrome,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--no-default-browser-check','--no-proxy-server',`--user-data-dir=${directory}`,'--virtual-time-budget=15000',
    '--dump-dom',`http://127.0.0.1:${port}/scripts/test-native-dashboard-browser.html`],{timeout:60000,maxBuffer:8*1024*1024});
  const match=stdout.match(/<pre id="browser-result">([^<]*)<\/pre>/);
  if(match?.[1]!=='PASS native dashboard browser flow')throw Error(match?.[1] || 'Browser result missing');
  console.log(match[1]);
} finally {
  vite.kill('SIGTERM');
  await rm(directory,{recursive:true,force:true,maxRetries:3});
}
