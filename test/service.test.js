import test from 'node:test';
import assert from 'node:assert/strict';
import {config,configured,seal,unseal,originGuard,setCookie} from '../server/core.js';
import {MemoryStore} from '../server/store.js';
import {createService} from '../server/service.js';
import {DemoUpstream} from '../server/demo.js';
import {authFailure,makePages,sanitize,Upstream,dateInput} from '../server/upstream.js';
import {calendarWindow} from '../shared/dates.js';
const c=config({ATLAS_LOCAL_DEV:'1',SESSION_SECRET:'a'.repeat(64)});
function harness(upstream=new DemoUpstream()){
  const store=new MemoryStore(c),service=createService(c,store,upstream);let jar={};
  async function call(name,body,overrides={}){const req={method:body?'POST':'GET',body,headers:{origin:c.origin,'content-type':'application/json',cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; ')},...overrides};const headers={};let data;const res={setHeader:(k,v)=>headers[k]=v,getHeader:k=>headers[k],end:value=>data=JSON.parse(value)};await service[name](req,res);for(const cookie of headers['Set-Cookie']||[]){const [key,value]=cookie.split(';')[0].split('=');jar[key]=value;}return {data,headers};}
  return {call,store};
}
async function login(h){await h.call('auth',{action:'login',phone:'9999999999',password:'demo'});return h.call('auth',{action:'otp',otp:'123456'});}
test('encrypted records reject tampering and production cannot use memory storage',()=>{const encrypted=seal(c,{authorization:'sensitive-token'});assert(!encrypted.includes('sensitive'));assert.deepEqual(unseal(c,encrypted),{authorization:'sensitive-token'});const tampered=Buffer.from(encrypted,'base64url');tampered[30]^=1;assert.throws(()=>unseal(c,tampered.toString('base64url')));assert.throws(()=>new MemoryStore({...c,local:false}));assert.equal(config({ATLAS_LOCAL_DEV:'1',ATLAS_DEMO:'1',VERCEL:'1'}).demo,false);});
test('cross-origin mutations fail and production cookies are secure',()=>{assert.throws(()=>originGuard({headers:{origin:'https://evil.test','content-type':'application/json'}},c),e=>e.status===403);const headers={};setCookie({getHeader:k=>headers[k],setHeader:(k,v)=>headers[k]=v},{...c,local:false},'test','id',50);assert.match(headers['Set-Cookie'][0],/HttpOnly; SameSite=Strict.*Secure/);});
test('OTP flow, ownership checks, encrypted cache, logout and no token in browser payload',async()=>{const h=harness();const challenge=await h.call('auth',{action:'login',phone:'9999999999',password:'demo'});assert.equal(challenge.data.needsOTP,true);await assert.rejects(()=>h.call('vehicles'),e=>e.status===401);await assert.rejects(()=>h.call('auth',{action:'otp',otp:'000000'}),e=>e.status===401);const authenticated=await h.call('auth',{action:'otp',otp:'123456'});assert.equal(authenticated.data.authenticated,true);assert(!JSON.stringify(authenticated.data).includes('token'));const vehicles=await h.call('vehicles');assert(!JSON.stringify(vehicles.data).includes('synthetic-vehicle-only'));const vehicle=vehicles.data.vehicles[0].id;
 await assert.rejects(()=>h.call('trips',{kind:'day',vehicle:'other',date:calendarWindow().today}),e=>e.status===403);
 const result=await h.call('trips',{kind:'day',vehicle,date:calendarWindow().today});assert.equal(result.data.data.length,1);const cached=await h.call('trips',{kind:'day',vehicle,date:calendarWindow().today});assert.equal(cached.data.cached,true);
 for(const [key,value] of h.store.values)if(key.startsWith('session:')||key.startsWith('data:'))assert(!String(value.value).includes('Marine Drive'));
 await h.call('auth',{action:'logout'});await assert.rejects(()=>h.call('vehicles'),e=>e.status===401);
});
test('upstream 429 creates account-wide cooldown without another upstream attempt',async()=>{const demo=new DemoUpstream();let calls=0;const h=harness({request:async(op,args)=>op==='day'?(calls++,{status:429,data:{},headers:new Headers(),retryAfter:30}):demo.request(op,args)});await login(h);const vehicle=(await h.call('vehicles')).data.vehicles[0].id;for(let i=0;i<2;i++)await assert.rejects(()=>h.call('trips',{kind:'day',vehicle,date:calendarWindow().today}),e=>e.status===429);assert.equal(calls,1);});
test('conflicting session is cleared only with explicit opt-in',async()=>{let cleared=0;const upstream={request:async(op,args)=>args.headers?.Cleartoken?(cleared++,{status:200,data:{Code:'200'},headers:new Headers({jwttoken:'token',refreshtoken:'refresh'})}):{status:200,data:{message:'AE1016'},headers:new Headers()}};const h=harness(upstream);await assert.rejects(()=>h.call('auth',{action:'login',phone:'9999999999',password:'demo'}),e=>e.code==='SESSION_CONFLICT');assert.equal(cleared,0);await h.call('auth',{action:'login',phone:'9999999999',password:'demo',replaceSession:true});assert.equal(cleared,1);});
test('pagination retains every route record and strips identifiers recursively',()=>{const model={tripRouteCoordinates:Array.from({length:500},(_,i)=>({index:i,text:'x'.repeat(100)})),stopOverCoordinates:[{lat:1}]};const pages=makePages('route',model,1000);assert(pages.length>1);assert.deepEqual(pages.flatMap(p=>p.data.tripRouteCoordinates),model.tripRouteCoordinates);assert.deepEqual(pages.flatMap(p=>p.data.stopOverCoordinates),model.stopOverCoordinates);assert.deepEqual(sanitize({VIN:'secret',nested:{jwttoken:'secret',distance:3}}),{nested:{distance:3}});assert.throws(()=>dateInput('2025-02-30'));});
test('upstream never follows credential-bearing redirects',async()=>{let calls=0;const upstream=new Upstream(async(url,options)=>{calls++;assert.equal(options.redirect,'manual');return new Response(null,{status:302,headers:{location:'https://other.example'}});});await assert.rejects(()=>upstream.request('vehicles',{authorization:'secret'}),e=>e.code==='REDIRECT_REJECTED');assert.equal(calls,1);});
test('header-only OTP success completes authentication without returning credentials to the browser',async()=>{
  for(const body of [null,'OTP verified']){
    const demo=new DemoUpstream();
    const actual=new Upstream(async()=>new Response(body,{status:200,headers:{jwtToken:'synthetic-access-token',refreshToken:'synthetic-refresh-token'}}));
    const h=harness({request:(operation,args)=>operation==='otp'?actual.request(operation,args):demo.request(operation,args)});
    const result=await login(h);
    assert.equal(result.data.authenticated,true);
    assert(!JSON.stringify(result).includes('synthetic-access-token'));
    assert(!JSON.stringify(result).includes('synthetic-refresh-token'));
    assert.equal((await h.call('auth')).data.authenticated,true);
  }
});
test('header-only direct login succeeds; malformed data and incomplete auth headers stay rejected',async()=>{
  const headers={jwttoken:'synthetic-access-token',refreshtoken:'synthetic-refresh-token'};
  const upstream=new Upstream(async()=>new Response(null,{status:200,headers}));
  const h=harness(upstream);
  assert.equal((await h.call('auth',{action:'login',phone:'9999999999',password:'demo'})).data.authenticated,true);
  await assert.rejects(()=>upstream.request('route',{authorization:'synthetic'}),e=>e.code==='BAD_RESPONSE');
  for(const headers of [{},{jwttoken:'only-one-token'}]){
    const incomplete=new Upstream(async()=>new Response(null,{status:200,headers}));
    await assert.rejects(()=>incomplete.request('otp'),e=>e.code==='BAD_RESPONSE');
  }
});
test('public leaderboard enrols each signed-in vehicle and restricts visibility changes to its owner',async()=>{const h=harness();assert.equal((await h.call('leaderboard',undefined,{headers:{}})).data.participants,0);await login(h);const vehicle=(await h.call('vehicles')).data.vehicles[0].id;let publicBoard=await h.call('leaderboard',undefined,{headers:{}});assert.equal(publicBoard.data.participants,1);assert.equal(publicBoard.data.own.length,0);assert(!JSON.stringify(publicBoard.data).includes('SYNTHETIC DATA'));await assert.rejects(()=>h.call('leaderboard',{action:'visibility',vehicle:'other',showRegistration:true}),e=>e.status===403);await assert.rejects(()=>h.call('leaderboard',{action:'score',vehicle,km:999999}),e=>e.code==='INVALID_ACTION');await h.call('leaderboard',{action:'visibility',vehicle,showRegistration:true});publicBoard=await h.call('leaderboard',undefined,{headers:{}});assert(publicBoard.data.entries[0].registration==='SYNTHETIC DATA');await h.call('trips',{kind:'day',vehicle,date:calendarWindow().today});assert.equal((await h.call('leaderboard',undefined,{headers:{}})).data.entries[0].km,12.4);});
test('three-month download limit applies to day, detail and route endpoints before fetching',async()=>{let calls=0;const demo=new DemoUpstream(),h=harness({request:(op,args)=>{calls++;return demo.request(op,args);}});await login(h);const vehicle=(await h.call('vehicles')).data.vehicles[0].id,baseline=calls;for(const input of [{kind:'day',date:'2020-01-01'},{kind:'detail',tripId:'01012001'},{kind:'route',tripId:'01012001'}])await assert.rejects(()=>h.call('trips',{vehicle,...input}),e=>e.code==='DATE_OUT_OF_RANGE');assert.equal(calls,baseline);});

test('nickname is owner-only, public and cannot alter scores or plate visibility',async()=>{
 const h=harness();await login(h);const vehicle=(await h.call('vehicles')).data.vehicles[0].id;
 await assert.rejects(()=>h.call('leaderboard',{action:'nickname',vehicle:'other',nickname:'Forged'}),e=>e.status===403);
 await h.call('leaderboard',{action:'nickname',vehicle,nickname:'  Explorer <3  ',km:999999,fuelLitres:999999,showRegistration:true});
 let row=(await h.call('leaderboard',undefined,{headers:{}})).data.entries[0];assert.equal(row.nickname,'Explorer <3');assert.equal(row.km,0);assert.equal(row.fuelLitres,null);assert.equal(row.masked,true);
 await h.call('vehicles');assert.equal((await h.call('leaderboard')).data.own[0].nickname,'Explorer <3');
 await h.call('trips',{kind:'day',vehicle,date:calendarWindow().today});row=(await h.call('leaderboard',undefined,{headers:{}})).data.entries[0];assert.equal(row.fuelLitres,0.849);assert.equal(row.fuelCoveredKm,12.4);
 await h.call('auth',{action:'logout'});await assert.rejects(()=>h.call('leaderboard',{action:'nickname',vehicle,nickname:'Anon'}),e=>e.status===401);
});

test('Vercel Upstash integration variables configure Redis without enabling local or demo mode',()=>{
 const env={VERCEL:'1',SESSION_SECRET:'a'.repeat(64),KV_REST_API_URL:'https://example.upstash.io',KV_REST_API_TOKEN:'synthetic-write-token',ATLAS_LOCAL_DEV:'1',ATLAS_DEMO:'1',APP_ORIGIN:'https://mahindra-mile-club.vercel.app'};
 const production=config(env);assert.equal(production.local,false);assert.equal(production.demo,false);assert.equal(production.redisURL,env.KV_REST_API_URL);assert.equal(production.redisToken,env.KV_REST_API_TOKEN);assert(configured(production));
 assert.equal(config({...env,UPSTASH_REDIS_REST_URL:'https://explicit.upstash.io'}).redisURL,'https://explicit.upstash.io');
 assert(!configured(config({...env,KV_REST_API_TOKEN:'',KV_REST_API_READ_ONLY_TOKEN:'read-only'})));
 assert.doesNotThrow(()=>originGuard({headers:{origin:env.APP_ORIGIN,'content-type':'application/json'}},production));
 assert.throws(()=>originGuard({headers:{origin:'https://other.vercel.app','content-type':'application/json'}},production),e=>e.code==='ORIGIN_REJECTED');
});

test('OTP rejection exposes the upstream reason and status without credentials or personal fields',async()=>{
 const demo=new DemoUpstream();let sends=0;
 const h=harness({request:async(op,args)=>{
  if(op!=='sendOTP')return demo.request(op,args);
  sends++;
  return {status:200,headers:new Headers(),data:{status:'Failure',code:'MFA400',message:`SMS delivery unavailable for 9999999999. ${args.authorization} eyJhbGciOiJIUzI1NiJ9.payload.signature https://example.test/token/secret`,jwt:'private-jwt',data:'private-account'}};
 }});
 await assert.rejects(()=>h.call('auth',{action:'login',phone:'9999999999',password:'demo'}),error=>{
  assert.equal(error.code,'OTP_SEND_REJECTED');assert.equal(error.status,502);
  assert.match(error.message,/SMS delivery unavailable/);assert.match(error.message,/Adrenox HTTP 200, code MFA400/);
  for(const secret of ['9999999999','demo-challenge','eyJhbGciOiJIUzI1NiJ9','example.test','private-jwt','private-account'])assert(!error.message.includes(secret));
  return true;
 });
 assert.equal(sends,1);assert.equal((await h.call('auth')).data.authenticated,false);
 await assert.rejects(()=>h.call('vehicles'),e=>e.status===401);
});
test('OTP errors distinguish a rejected challenge, backend failure and lowercase rate-limit code',()=>{
 for(const [reply,expected] of [
  [{status:401,data:{}},{code:'OTP_SEND_REJECTED',status:401,text:/device-verification session/}],
  [{status:503,data:{}},{code:'OTP_SEND_REJECTED',status:502,text:/Adrenox HTTP 503/}],
  [{status:200,data:{code:'429'},retryAfter:120},{code:'UPSTREAM_RATE_LIMIT',status:429,retryAfter:120}],
  [{status:200,data:{code:'AE1013'}},{code:'AE1013',status:502,text:/account is locked/}]
 ])assert.throws(()=>authFailure(reply,'Send OTP'),e=>{assert.equal(e.code,expected.code);assert.equal(e.status,expected.status);if(expected.text)assert.match(e.message,expected.text);if(expected.retryAfter)assert.equal(e.retryAfter,expected.retryAfter);return true;});
});
test('observed HTTP 200 daily OTP limit is reported without an invented reset time or retry',async()=>{
 const demo=new DemoUpstream();let sends=0;
 const h=harness({request:async(op,args)=>{
  if(op!=='sendOTP')return demo.request(op,args);
  sends++;return {status:200,headers:new Headers(),retryAfter:30,data:{status:'Failure',message:'OTP generation has reached maximum limit for the day. Please try next day'}};
 }});
 await assert.rejects(()=>h.call('auth',{action:'login',phone:'9999999999',password:'demo'}),e=>{
  assert.equal(e.code,'OTP_DAILY_LIMIT');assert.equal(e.status,429);assert.equal(e.retryAfter,0);assert.match(e.message,/next day/);return true;
 });
 assert.equal(sends,1);assert.equal((await h.call('auth')).data.authenticated,false);
});
test('lowercase device challenge uses the same OTP verification and never accepts an unsuccessful send',async()=>{
 const demo=new DemoUpstream();
 const h=harness({request:async(op,args)=>{const reply=await demo.request(op,args);if(op==='login')reply.data={code:'AE1500'};return reply;}});
 assert.equal((await login(h)).data.authenticated,true);
 for(const data of [{},{status:'Failure'},{status:'Success',code:'200'}]){
  const h=harness({request:(op,args)=>op==='sendOTP'?Promise.resolve({status:503,data,headers:new Headers()}):demo.request(op,args)});
  await assert.rejects(()=>h.call('auth',{action:'login',phone:'9999999999',password:'demo'}),e=>e.code==='OTP_SEND_REJECTED');
 }
});
