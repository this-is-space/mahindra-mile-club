import {calendarWindow,inDownloadWindow} from './shared/dates.js';
import {rangeLabel} from './calendar.js';
import {connectLeaderboard,leaderboardSlots} from './leaderboard.js';
import {DownloadPool} from './shared/pool.js';
import {BrowserStore} from './storage.js';
import {normalizeTrip} from './shared/normalize.js';

const el=id=>document.getElementById(id),store=new BrowserStore();
let account,vehicle,prefix,parallel=6,pool,records=new Map(),days=new Map(),generation=0,updateTimer,workerId=0;
const workerJobs=new Map();
let worker;try{worker=new Worker('/normalize-worker.js',{type:'module'});worker.onmessage=({data})=>{const job=workerJobs.get(data.id);if(!job)return;workerJobs.delete(data.id);data.error?job.reject(Error(data.error)):job.resolve(data.result);};worker.onerror=()=>{for(const job of workerJobs.values())job.reject(Error('Route processing failed. Reload to resume.'));workerJobs.clear();worker.terminate();worker=null;};}catch{}
const normalize=(record,model)=>worker?new Promise((resolve,reject)=>{const id=++workerId;workerJobs.set(id,{resolve,reject});worker.postMessage({id,record:{...record,routePages:undefined},model});}):Promise.resolve(normalizeTrip(record,model));
async function request(path,input,signal){const response=await fetch(path,{method:input?'POST':'GET',headers:input?{'Content-Type':'application/json'}:{},body:input?JSON.stringify(input):undefined,signal,credentials:'same-origin',cache:'no-store'});const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'Request failed.'),{status:response.status,code:data.code,retryAfter:data.retryAfter});return data;}
function message(text){el('authMessage').textContent=text;}
let pendingReset=false;function changed(reset=false){pendingReset||=reset;if(updateTimer)return;updateTimer=setTimeout(()=>{updateTimer=null;const reset=pendingReset;pendingReset=false;window.dispatchEvent(new CustomEvent('atlas:data',{detail:{reset}}));},250);}
function warning(text){el('syncWarning').textContent=text;el('syncWarning').hidden=!text;}
async function save(key,value,scope=prefix){try{await store.put(scope+key,value);}catch{warning('Browser storage is full or unavailable. Downloads continue in memory; export them before closing this tab.');}}
window.AtlasData={
  async index(){return {trips:[...records.values()].filter(r=>r.normalized&&inDownloadWindow(r.normalized.summary.date)).map(r=>r.normalized.summary)};},
  async trip(id){pool?.promote('detail:'+id);pool?.promote('route:'+id+':0');const r=records.get(id);if(r?.normalized&&!inDownloadWindow(r.normalized.summary.date))throw Error('This trip is outside the last three months.');if(!r?.normalized)throw Error('This trip is still loading.');return r.normalized;},
  syncNow(){el('syncPanel').scrollIntoView({behavior:'smooth',block:'center'});el('syncStart').focus();}
};
const updates=new WeakMap();
async function updateRecord(record,model){const scope=prefix,version=generation;const pending=(updates.get(record)||Promise.resolve()).catch(()=>{}).then(async()=>{record.normalized=await normalize(record,model);if(generation!==version)return;await save('trip:'+record.id,record,scope);changed();});updates.set(record,pending);await pending;}
const seenFailures=new WeakSet();
function progress(s){window.dispatchEvent(new CustomEvent('atlas:download-busy',{detail:!!(s.active||s.queued)}));if(pool?.reservedSlots&&leaderboardSlots()===0){if(pool.concurrency===pool.maximum)pool.concurrency=parallel;pool.maximum=parallel;pool.reservedSlots=0;}for(const job of pool?.failures.values()||[]){if(seenFailures.has(job))continue;seenFailures.add(job);const [kind,id]=job.key.split(':'),record=records.get(id);if(record&&(kind==='route'||kind==='detail')){record[kind+'Status']='failed';updateRecord(record).catch(()=>{});}}el('syncProgress').max=Math.max(1,s.total);el('syncProgress').value=s.done+s.failed;el('syncStatus').textContent=s.paused?'Paused':s.cooldown?`Cooling down · ${s.cooldown}s`:s.active||s.queued?'Downloading':'Up to date';el('syncCounts').textContent=`${s.done} / ${s.total} requests · ${s.active} active · ${s.failed} failed · up to ${s.parallel} parallel`;el('pauseSync').textContent=s.paused?'Resume':'Pause';el('pauseSync').disabled=!s.active&&!s.queued;el('retrySync').hidden=!s.failed;el('syncStart').disabled=!!(s.active||s.queued);el('vehicleSelect').disabled=!!(s.active||s.queued);if(s.failed){el('syncStatus').textContent=s.paused?'Sign in to resume':'Some downloads need retry';warning([...pool.failures.values()][0]?.error?.message||'Some downloads failed. Retry failed requests.');}if(pool?.authExpired){pool.authExpired=false;el('dashboard').hidden=true;el('logoutButton').hidden=true;el('authSection').hidden=false;el('loginForm').hidden=false;el('otpForm').hidden=true;message('Your session expired. Sign in again; saved downloads will resume.');}}
function addTrip(record,runGeneration){
  const scope=prefix;
  if(record.detailStatus!=='complete')pool.add('detail:'+record.id,async signal=>{const result=await request('/api/trips',{kind:'detail',vehicle,tripId:record.id},signal);if(generation!==runGeneration)return;record.detail=result.data;record.detailStatus='complete';await updateRecord(record);});
  if(record.routeStatus==='complete')return;
  const routePage=page=>{if(record.routePages?.[page])return;pool.add('route:'+record.id+':'+page,async signal=>{
    const result=await request('/api/trips',{kind:'route',vehicle,tripId:record.id,page},signal);if(generation!==runGeneration)return;
    record.routePages??={};record.routePages[page]=result.data;record.routePageCount=result.pages;
    for(let i=0;i<result.pages;i++)routePage(i);
    if(Object.keys(record.routePages).length===result.pages){const model={tripRouteCoordinates:[],stopOverCoordinates:[]};for(let i=0;i<result.pages;i++){model.tripRouteCoordinates.push(...record.routePages[i].tripRouteCoordinates);model.stopOverCoordinates.push(...record.routePages[i].stopOverCoordinates);}record.routeStatus='complete';await updateRecord(record,model);delete record.routePages;if(generation===runGeneration)await save('trip:'+record.id,record,scope);}else await save('trip:'+record.id,record,scope);
  });};
  for(let page=0;page<(record.routePageCount||1);page++)routePage(page);
}
function startSync(){
  const from=el('syncFrom').value,to=el('syncTo').value;
  if(!from||!to||from>to){warning('Choose a valid start and end date.');return;}
  const first=Date.parse(from+'T00:00:00Z'),last=Date.parse(to+'T00:00:00Z'),count=Math.round((last-first)/86400000)+1;
  if(!inDownloadWindow(from)||!inDownloadWindow(to)){warning('Choose dates within the last three calendar months through today (IST).');return;}
  window.dispatchEvent(new Event('atlas:apply-download-range'));
  window.dispatchEvent(new CustomEvent('atlas:download-busy',{detail:true}));
  pool?.cancel();const runGeneration=++generation,scope=prefix;warning('');
  pool=new DownloadPool({concurrency:Math.max(1,parallel-leaderboardSlots()),onProgress:s=>queueMicrotask(()=>{if(generation===runGeneration)progress(s);})});
  pool.reservedSlots=leaderboardSlots();
  const enqueueDay=(date,page=0)=>pool.add('day:'+date+':'+page,async signal=>{
    const result=await request('/api/trips',{kind:'day',vehicle,date,page},signal);if(generation!==runGeneration)return;
    const checkpoint=days.get(date)||{pages:{},updated:0};checkpoint.pages[page]=true;checkpoint.total=result.pages;
    for(const raw of result.data){const id=String(raw.tripId);let r=records.get(id);if(!r){r={id,date,summaryRaw:raw};records.set(id,r);}else r.summaryRaw=raw;await updateRecord(r);addTrip(r,runGeneration);}
    if(generation!==runGeneration)return;checkpoint.updated=Date.now();days.set(date,checkpoint);await save('day:'+date,checkpoint,scope);
    for(let i=0;i<result.pages;i++)if(!checkpoint.pages[i])enqueueDay(date,i);
  });
  for(let time=last;time>=first;time-=86400000){const date=new Date(time).toISOString().slice(0,10),cached=days.get(date);
    // Refresh recent days to discover newly completed trips; older checkpoints resume instantly.
    const recent=Date.now()-time<3*86400000;
    if(recent){days.delete(date);enqueueDay(date);}else for(let page=0;page<(cached?.total||1);page++)if(!cached?.pages[page])enqueueDay(date,page);
  }
  for(const r of records.values())if(r.date>=from&&r.date<=to){if(r.summaryRaw.pktStatus===1){r.detailStatus='pending';r.routeStatus='pending';delete r.routePages;delete r.routePageCount;}addTrip(r,runGeneration);}
  progress(pool.snapshot());
}
async function selectVehicle(){
  pool?.cancel();generation++;records=new Map();days=new Map();vehicle=el('vehicleSelect').value;prefix=account+':'+vehicle+':';
  try{for(const row of await store.all(prefix)){const key=row.key.slice(prefix.length);if(key.startsWith('trip:')&&inDownloadWindow(row.value.date))records.set(key.slice(5),row.value);else if(key.startsWith('day:')&&inDownloadWindow(key.slice(4)))days.set(key.slice(4),row.value);}}catch{warning('Persistent browser storage is unavailable. Keep this tab open and export your data.');}
  window.dispatchEvent(new Event('atlas:vehicle'));changed(true);el('syncStatus').textContent=records.size?'Saved trips restored':'Ready to download';el('syncCounts').textContent=`${records.size} saved trips in this browser`;el('syncStart').disabled=!vehicle;el('pauseSync').disabled=true;el('retrySync').hidden=true;
}
async function signedIn(data){
  account=data.account;parallel=data.parallel||6;el('accountLabel').textContent=(data.demo?'DEMO · ':'')+(data.maskedPhone||'Connected');
  const result=await request('/api/vehicles');el('vehicleSelect').replaceChildren(...result.vehicles.map(v=>new Option(v.name+(v.registration?' · '+v.registration:''),v.id)));
  el('authSection').hidden=true;el('signInButton').hidden=true;el('dashboard').hidden=false;el('logoutButton').hidden=false;el('syncPanel').hidden=false;
  await selectVehicle();connectLeaderboard(request,result.vehicles);if(!result.vehicles.length)warning('No connected vehicles were returned for this account.');
}
function otpScreen(data,focus=true){el('authSection').hidden=false;el('loginForm').hidden=true;el('otpForm').hidden=false;el('otpTarget').textContent=data.maskedPhone||'your registered mobile';message('OTP sent. New-device verification may sign out your phone.');if(focus)el('otp').focus();}
async function submit(form,input){const button=form.querySelector('[type=submit]');button.disabled=true;message('Connecting securely…');try{const data=await request('/api/auth',input);el('password').value='';el('otp').value='';if(data.needsOTP)otpScreen(data);else await signedIn(data);}catch(error){message(error.message);if(error.code==='SESSION_CONFLICT')el('replaceLabel').classList.add('highlight');}finally{button.disabled=false;}}
el('loginForm').onsubmit=event=>{event.preventDefault();submit(event.currentTarget,{action:'login',phone:el('phone').value,password:el('password').value,replaceSession:el('replaceSession').checked});};
el('otpForm').onsubmit=event=>{event.preventDefault();submit(event.currentTarget,{action:'otp',otp:el('otp').value});};
el('resendOtp').onclick=async()=>{el('resendOtp').disabled=true;try{await request('/api/auth',{action:'resend'});message('A new OTP was sent.');}catch(e){message(e.message);}finally{setTimeout(()=>el('resendOtp').disabled=false,60000);}};
el('backLogin').onclick=()=>{el('otpForm').hidden=true;el('loginForm').hidden=false;message('');};
el('logoutButton').onclick=async()=>{el('logoutButton').disabled=true;window.dispatchEvent(new Event('atlas:signout'));pool?.cancel();generation++;try{await request('/api/auth',{action:'logout'});if(el('forgetOnLogout').checked&&prefix)await store.clear(prefix);location.reload();}catch(e){warning(e.message);el('logoutButton').disabled=false;}};
el('vehicleSelect').onchange=selectVehicle;el('syncStart').onclick=startSync;
el('pauseSync').onclick=()=>pool?.paused?pool.resume():pool?.pause();el('retrySync').onclick=()=>{warning('');pool?.retryFailed();};
el('forgetTrips').onclick=async()=>{pool?.cancel();generation++;window.dispatchEvent(new CustomEvent('atlas:download-busy',{detail:false}));await store.clear(prefix);records.clear();days.clear();changed(true);el('syncStart').disabled=false;el('vehicleSelect').disabled=false;el('syncStatus').textContent='Browser copy removed';};
el('backupTrips').onclick=()=>{const blob=new Blob([JSON.stringify({format:'adrenox-atlas',version:1,exportedAt:new Date().toISOString(),trips:[...records.values()].filter(r=>inDownloadWindow(r.date)).map(({routePages,...r})=>r)},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='mahindra-mile-club-backup.json';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);};
const dateWindow=calendarWindow();el('syncTo').value=dateWindow.today;el('syncFrom').value=dateWindow.start;rangeLabel('sync');
window.addEventListener('atlas:session-expired',()=>{pool?.pause();el('dashboard').hidden=true;el('logoutButton').hidden=true;el('signInButton').hidden=false;el('authSection').hidden=false;el('loginForm').hidden=false;el('otpForm').hidden=true;message('Your session expired. Sign in again to update your monthly standing and resume downloads.');});
function showLogin(){el('authSection').hidden=false;el('authSection').scrollIntoView({behavior:'smooth'});el('phone').focus({preventScroll:true});}
el('signInButton').onclick=showLogin;el('leaderboardCta').onclick=showLogin;el('journeysNav').onclick=()=>{if(account&&!el('dashboard').hidden)el('dashboard').scrollIntoView({behavior:'smooth'});else showLogin();};
try{await store.open();}catch{store.persistent=false;}
try{const data=await request('/api/auth');if(data.demo){el('demoNotice').hidden=false;el('phone').value='9999999999';el('password').value='demo';}if(data.authenticated)await signedIn(data);else if(data.needsOTP)otpScreen(data,false);}catch(e){message(e.message);}
