let testing=false;
const items=['OWNER','VIEWER'].map((effective_role,index)=>({
  connection_id:crypto.randomUUID(),connection_name:index?'Warehouse':'Finance BI',effective_role,
  connection_type:'sqlserver',server_host:'studio.example.test',server_port:1433,
  database_name:'Reporting',login_username:'test_login',is_active:true,credential_state:'READY',
}));
const user={id:crypto.randomUUID(),kind:'USER',name:'Dina Putri'};
const initialOwner=crypto.randomUUID();
const transferred=new Set<string>();
const group={id:crypto.randomUUID(),kind:'GROUP',name:'Finance'};
let grants:{id:string;kind:string;name:string;access_role:string}[]=[];
export function connectionFixture(url:string,opts?:RequestInit){
  if(!testing)return;
  const ok=(data:unknown)=>Response.json({success:true,data});
  if(url.endsWith('/native-connections'))return ok(items);
  if(url.endsWith('/connector-capabilities'))return ok({});
  if(url.includes('/sharing/CONNECTION/')||url.includes('/sharing/DATASET/')){
    const key=url.split('/sharing/')[1].split('?')[0];
    const allowed=key!=='CONNECTION/'+items[1].connection_id;
    const moved=transferred.has(key);
    const u=new URL(url,location.origin);
    if(u.searchParams.has('purpose')&&u.searchParams.get('purpose')!=='transfer')throw Error('Invalid transfer search');
    const can_manage=allowed;
    if(u.search)return ok(u.searchParams.get('principal_type')==='USER'?[user]:[group]);
    return ok({owner_user_id:moved?user.id:initialOwner,owner_name:moved?user.name:'Rani Utami',
      effective_role:allowed?(moved?'ADMIN':'OWNER'):'VIEWER',can_manage,can_transfer:allowed,shares:can_manage?grants:[]});
  }
  if(url.includes('/native-preview/access/')&&opts?.method==='POST'){
    const key=url.split('/native-preview/access/')[1];
    const request=JSON.parse(String(opts.body));
    if(request.action==='TRANSFER'){
      if(request.principal_type!=='USER'||request.expected_owner_id!==initialOwner||request.principal_id!==user.id||'access_role' in request)throw Error('Invalid transfer');
      transferred.add(key);
      return ok({});
    }
    const recipient=request.principal_type==='USER'?user:group;
    if(request.principal_id!==recipient.id)throw Error('Wrong recipient');
    grants=grants.filter(g=>g.id!==recipient.id);
    if(request.action==='SHARE')grants.push({...recipient,access_role:request.access_role});
    return ok({});
  }
}
export async function testConnections(){
  testing=true;
  const wait=()=>new Promise(resolve=>setTimeout(resolve,400));
  const get=(s:string)=>{
    const el=document.querySelector<HTMLElement>(s);
    if(!el)throw Error('Connections missing '+s);
    return el;
  };
  const click=async(s:string)=>{get(s).click();await wait()};
  const change=async(s:string,value:string)=>{
    const el=get(s);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);
    el.dispatchEvent(new Event(el instanceof HTMLInputElement?'input':'change',{bubbles:true}));
    await wait();
  };
  const first='.connection-list-split .u-dataset-entry-shell:first-child ';
  const panel='.connection-access-summary .ownership-trigger';
  const selectOwner=async()=>{
    await click('.native-access-popup .owner-transfer-start');
    await change('[aria-label="Cari pemilik baru"]','Dina');
    await click('.owner-transfer-user');
  };
  const confirmOwner=async(key:string)=>{
    await click('.owner-transfer-confirm');
    if(!transferred.has(key)||!get('.native-access-popup .ownership-person').textContent?.includes(user.name))throw Error('Transfer failed '+key);
  };
  try {
    await click('.studio-command-card--connections');
    await click('.cu-tabs button:nth-child(2)');
    await click(first+'button');
    await click(first+'.ownership-trigger');
    if(!get('.native-access-popup').textContent?.includes('Finance BI'))throw Error('Connection name missing');
    await change('.ownership-search','Dina');
    await click('[aria-label="Share with Dina Putri"]');
    await change('[aria-label="Access role for Dina Putri"]','EDITOR');
    if(!get(panel).title.includes('Dina Putri (EDITOR)'))throw Error('Inspector out of sync');
    await change('[aria-label="Recipient type"]','GROUP');
    await change('.ownership-search','Finance');
    await click('[aria-label="Share with Finance"]');
    await change('.ownership-search','');
    if(!get(first+'.ownership-trigger').title.includes('Finance (VIEWER)'))throw Error('Group missing');
    if(location.search==='?connections')return;
    await click('.native-access-popup [aria-label="Close"]');
    await click(panel);
    await click('[aria-label="Revoke access: Dina Putri"]');
    await click('.ca-core-dialog .ca-dialog-primary');
    await click('[aria-label="Revoke access: Finance"]');
    await click('.ca-core-dialog .ca-dialog-primary');
    if(grants.length||!get(first+'.ownership-trigger').title.includes('No direct shares'))throw Error('Revoke failed');
    await click('.native-access-popup [aria-label="Close"]');
    await click(panel);
    await selectOwner();
    await click('.owner-transfer-actions button');
    if(transferred.size)throw Error('Cancel submitted transfer');
    await selectOwner();
    if(location.search==='?transfer')return;
    await confirmOwner('CONNECTION/'+items[0].connection_id);
    if(!get(first+'.ownership-trigger').title.includes(user.name))throw Error('Catalog owner not updated');
    await click('.native-access-popup [aria-label="Close"]');
    await click('.connection-list-split .u-dataset-entry-shell:last-child button');
    await click(panel);
    if(!get('.native-access-popup').textContent?.includes('VIEWER')||document.querySelector('.native-access-popup input,.owner-transfer-start,.connection-inspector-dock')||get('.connection-inspector-deck').textContent?.includes('test_login'))throw Error('Viewer controls');
    await click('.native-access-popup [aria-label="Close"]');
    await click('.cu-tabs button:nth-child(3)');
    if(document.querySelector('.connections-page .ownership-trigger'))throw Error('Archived connection sharing');
    await click('.studio-window-close');
    await click('.studio-command-card--datasets');
    for(const [id,name] of [['a','Daily Tracking'],['live','Visit details']]){
      const row=Array.from(document.querySelectorAll<HTMLElement>('.datasets-row-shell')).find(el=>el.textContent?.includes(name))!;
      row.querySelector<HTMLButtonElement>('.ownership-trigger')!.click();
      await wait();
      await selectOwner();
      if(!get('.native-access-popup').textContent?.includes(name))throw Error('Missing dataset name');
      await confirmOwner('DATASET/'+id);
      await click('.native-access-popup [aria-label="Close"]');
    }
    await click('.studio-window-close');
  } finally {testing=false;}
}
