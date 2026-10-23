import {randomBytes} from 'node:crypto';
import {AppError,assertConfigured,body,cookies,digest,headerValue,id,json,originGuard,seal,setCookie,unseal} from './core.js';
import {authCode,authFailure,authTokens,dataPayload,dateInput,makePages,sanitize,tripInput} from './upstream.js';

import {calendarWindow,inDownloadWindow,tripDate} from '../shared/dates.js';
import {Leaderboard,vehicleIdentity} from './leaderboard.js';

const SESSION='atlas_session',DEVICE='atlas_device';
export function createService(c,store,upstream){
  const board=new Leaderboard(c,store),now=()=>c.now?.()??Date.now();
  const sessionKey=sid=>'session:'+digest(c,sid);
  async function session(req,required=true){const sid=cookies(req)[SESSION];if(!sid||!/^[\w-]{43}$/.test(sid)){if(required)throw new AppError('SIGN_IN_REQUIRED','Please sign in to Adrenox.',401);return null;}const raw=await store.get(sessionKey(sid));if(!raw){if(required)throw new AppError('SESSION_EXPIRED','Session expired. Sign in again to resume.',401);return null;}const value=unseal(c,raw);if(value.expires<=Date.now()){await store.del(sessionKey(sid));if(required)throw new AppError('SESSION_EXPIRED','Session expired. Sign in again to resume.',401);return null;}return {sid,...value};}
  async function save(s,ttl){const {sid,...value}=s;await store.set(sessionKey(sid),seal(c,value),ttl);}
  async function rotate(req,res,value,ttl){const previous=cookies(req)[SESSION],sid=id();const s={...value,sid,expires:Date.now()+ttl*1000};await save(s,ttl);if(previous)await store.del(sessionKey(previous));setCookie(res,c,SESSION,sid,ttl);return s;}
  function device(req,res){let value=cookies(req)[DEVICE];if(!/^[a-f\d]{16}$/.test(value||''))value=randomBytes(8).toString('hex');setCookie(res,c,DEVICE,value,31536000);return value;}
  async function signedIn(req){const s=await session(req);if(s.stage!=='authenticated')throw new AppError('OTP_REQUIRED','Complete device verification first.',401);return s;}
  async function limitedAuth(req,phone){const ip=String(req.headers['x-vercel-forwarded-for']||req.headers['x-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0];await store.rate('login-ip:'+digest(c,ip),20,900);await store.rate('login-account:'+digest(c,phone),6,900);}
  async function complete(req,res,reply,account,maskedPhone,deviceId){const authorization=authTokens(reply);if(reply.status!==200||!authorization)authFailure(reply,'Verification');const s=await rotate(req,res,{stage:'authenticated',account,maskedPhone,deviceId,authorization,vehicles:null},c.sessionTTL);json(res,{authenticated:true,account:s.account,maskedPhone,parallel:c.parallel,demo:c.demo});}
  async function sendOTP(s){await store.rate('otp-send:'+s.account,1,60);const reply=await upstream.request('sendOTP',{authorization:s.temporary});if(reply.status!==200||String(reply.data?.status).toLowerCase()!=='success')authFailure(reply,'Send OTP',[s.temporary]);}

  async function auth(req,res){
    assertConfigured(c);
    if(req.method==='GET'){const s=await session(req,false);return json(res,{authenticated:s?.stage==='authenticated',needsOTP:s?.stage==='otp',account:s?.stage==='authenticated'?s.account:undefined,maskedPhone:s?.maskedPhone,parallel:c.parallel,demo:c.demo});}
    if(req.method!=='POST')throw new AppError('METHOD_NOT_ALLOWED','Method not allowed.',405);
    originGuard(req,c);const input=await body(req);if(!input||typeof input!=='object')throw new AppError('INVALID_INPUT','Invalid request.');
    if(input.action==='login'){
      const phone=String(input.phone||'').trim();if(!/^\d{10}$/.test(phone))throw new AppError('INVALID_PHONE','Enter a 10-digit registered mobile number.');
      const password=headerValue(input.password,256);await limitedAuth(req,phone);
      const account=digest(c,'account:'+phone),maskedPhone='••••••'+phone.slice(-4),deviceId=device(req,res);
      const release=await store.lock('auth:'+account,55);
      try{
        const headers={Source:'MMCApp',AppLogin:'W601App','X-Auth-Username':phone,'X-Auth-Password':password,AppUniqueId:deviceId};
        let reply=await upstream.request('login',{headers});
        if(reply.status===200&&/AE1016/i.test(String(reply.data?.message))&&input.replaceSession===true)reply=await upstream.request('login',{headers:{...headers,Cleartoken:'clearToken'}});
        if(reply.status!==200)authFailure(reply);
        const code=authCode(reply);
        if(code.toUpperCase()==='AE1500'){
          const temporary=reply.headers.get('x-amzn-remapped-authorization');if(!temporary)authFailure(reply);
          const challenge={stage:'otp',temporary:headerValue(temporary),deviceId,account,maskedPhone};await sendOTP(challenge);
          await rotate(req,res,challenge,600);return json(res,{needsOTP:true,maskedPhone,retryAfter:60});
        }
        if(code&&code!=='200')authFailure(reply);
        return await complete(req,res,reply,account,maskedPhone,deviceId);
      }finally{await release();}
    }
    if(input.action==='logout'){
      const sid=cookies(req)[SESSION];if(sid)await store.del(sessionKey(sid));setCookie(res,c,SESSION,'',0);return json(res,{authenticated:false});
    }
    if(input.action==='otp'||input.action==='resend'){
      const s=await session(req);if(s.stage!=='otp')throw new AppError('NO_CHALLENGE','Start a new login to request an OTP.');
      const release=await store.lock('auth:'+s.account,45);
      try{
        if(input.action==='resend'){await sendOTP(s);return json(res,{needsOTP:true,retryAfter:60});}
        if(!/^\d{4,8}$/.test(input.otp||''))throw new AppError('INVALID_OTP','Enter the 4–8 digit OTP.');
        await store.rate('otp-verify:'+s.account,5,600);
        const reply=await upstream.request('otp',{authorization:s.temporary,headers:{OTP:input.otp,AppUniqueId:s.deviceId}});
        return await complete(req,res,reply,s.account,s.maskedPhone,s.deviceId);
      }finally{await release();}
    }
    throw new AppError('INVALID_ACTION','Unknown authentication action.');
  }

  async function vehicles(req,res){
    assertConfigured(c);if(req.method!=='GET')throw new AppError('METHOD_NOT_ALLOWED','Method not allowed.',405);
    const s=await signedIn(req);
    if(!s.vehicles){
      const release=await store.lock('vehicles:'+s.sid,35);
      try{
        const reply=await upstream.request('vehicles',{authorization:s.authorization});
        if(reply.data?.status&&String(reply.data.status).toLowerCase()!=='success')throw new AppError('ACCOUNT_REJECTED','Adrenox could not load this account.',502);
        const account=dataPayload(reply,'data');if(!Array.isArray(account.vehicleList))throw new AppError('NO_VEHICLES','No vehicle list was returned.',502);
        s.vehicles=account.vehicleList.filter(v=>v&&typeof v.vin==='string'&&v.vin).map(v=>({id:digest(c,s.account+':'+v.vin).slice(0,24),vin:v.vin,name:String(v.vehicleName||'My vehicle'),registration:String(v.registrationNumber||''),variant:String(v.variantName||''),boardId:vehicleIdentity(c,v)}));
        await save(s,Math.max(1,Math.ceil((s.expires-Date.now())/1000)));
      }finally{await release();}
    }
    for(let i=0;i<s.vehicles.length;i+=6)await Promise.all(s.vehicles.slice(i,i+6).map(v=>board.register(v)));
    return json(res,{vehicles:s.vehicles.map(({vin,...vehicle})=>vehicle),parallel:c.parallel});
  }

  async function trips(req,res){
    assertConfigured(c);if(req.method!=='POST')throw new AppError('METHOD_NOT_ALLOWED','Method not allowed.',405);originGuard(req,c);
    const input=await body(req);if(!input||!['day','detail','route'].includes(input.kind))throw new AppError('INVALID_OPERATION','Unknown download operation.');
    const s=await signedIn(req),vehicle=s.vehicles?.find(v=>v.id===input.vehicle);
    if(!vehicle)throw new AppError('VEHICLE_FORBIDDEN','Select a vehicle belonging to this account.',403);
    const key=input.kind==='day'?dateInput(input.date):tripInput(input.tripId),page=input.page??0;
    const date=input.kind==='day'?key:tripDate(key);
    if(!inDownloadWindow(date,now()))throw new AppError('DATE_OUT_OF_RANGE','Downloads are limited to the last three calendar months through today (IST).');
    if(!Number.isInteger(page)||page<0||page>10000)throw new AppError('INVALID_PAGE','Invalid page.');
    const cache='data:'+digest(c,[s.account,vehicle.id,input.kind,key].join(':'));
    const cached=await store.get(cache+':'+page);if(cached){const value=unseal(c,cached);if(input.kind==='day')await board.observe(vehicle,key,value.data,value.fetchedAt||now(),value.pages===1);return json(res,{...value,cached:true});}
    const cooldown=Number(await store.get('cooldown:'+s.account)||0);if(cooldown>Date.now())throw new AppError('UPSTREAM_RATE_LIMIT','Adrenox downloads are cooling down.',429,Math.ceil((cooldown-Date.now())/1000));
    const unlock=await store.lock(cache,45);let release;
    try{
      await store.rate('data:'+s.account,c.perMinute,60);release=await store.lease(s.account);
      const request=input.kind==='day'?{vehicleId:vehicle.vin,startDate:key.split('-').reverse().join('/')}:{vehicleId:vehicle.vin,tripId:key};
      const fetchedAt=now();
      const reply=await upstream.request(input.kind,{authorization:s.authorization,body:request});
      const value=sanitize(dataPayload(reply,'dataModel',input.kind==='day'?'array':'object'));
      if(input.kind==='route'&&(!Array.isArray(value.tripRouteCoordinates)||(value.stopOverCoordinates!=null&&!Array.isArray(value.stopOverCoordinates))))throw new AppError('BAD_RESPONSE','Adrenox returned an invalid route.',502);
      if(input.kind==='day'&&value.some(v=>!v||!/^\d{8}$/.test(v.tripId||'')))throw new AppError('BAD_RESPONSE','Adrenox returned an invalid trip list.',502);
      if(input.kind==='day')await board.observe(vehicle,key,value,fetchedAt);
      const pages=makePages(input.kind,value).map(p=>({...p,fetchedAt}));
      // Bounded writes: no large Redis pipeline or Vercel response body.
      for(let i=0;i<pages.length;i+=6)await Promise.all(pages.slice(i,i+6).map((p,j)=>store.set(cache+':'+(i+j),seal(c,p),c.cacheTTL)));
      if(page>=pages.length)throw new AppError('PAGE_NOT_FOUND','This data page does not exist.',404);
      return json(res,{...pages[page],cached:false});
    }catch(error){
      if(error.code==='UPSTREAM_RATE_LIMIT')await store.set('cooldown:'+s.account,String(Date.now()+error.retryAfter*1000),error.retryAfter);
      if(error.code==='SESSION_EXPIRED')await store.del(sessionKey(s.sid));
      throw error;
    }finally{if(release)await release();await unlock();}
  }
  async function leaderboard(req,res){
    assertConfigured(c);
    if(req.method==='GET'){const s=await session(req,false);return json(res,await board.read(s?.stage==='authenticated'?s.vehicles||[]:[]));}
    if(req.method!=='POST')throw new AppError('METHOD_NOT_ALLOWED','Method not allowed.',405);
    originGuard(req,c);const s=await signedIn(req),input=await body(req);
    const vehicle=s.vehicles?.find(v=>v.id===input?.vehicle);if(!vehicle)throw new AppError('VEHICLE_FORBIDDEN','Select a vehicle belonging to this account.',403);
    if(input.action==='visibility')return json(res,await board.visibility(vehicle,input.showRegistration));
    if(input.action==='nickname')return json(res,await board.nickname(vehicle,input.nickname));
    throw new AppError('INVALID_ACTION','Choose a nickname or registration visibility setting.');
  }
  return {auth,vehicles,trips,leaderboard};
}
