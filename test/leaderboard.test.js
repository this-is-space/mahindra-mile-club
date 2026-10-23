import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {config} from '../server/core.js';
import {MemoryStore} from '../server/store.js';
import {LocalStore} from '../server/local-store.js';
import {Leaderboard,maskRegistration,vehicleIdentity} from '../server/leaderboard.js';
import {calendarWindow,inDownloadWindow,tripDate,rangeContains,shiftMonth} from '../shared/dates.js';
const now=Date.parse('2026-10-23T10:00:00Z'),c={...config({ATLAS_LOCAL_DEV:'1',SESSION_SECRET:'b'.repeat(64)}),now:()=>now};
const vehicle={id:'private-id',boardId:'vehicle-a',name:'XUV700',variant:'AX7 Diesel',registration:'MH01AB1234'};
const trip=(id,km,date='2026-10-01')=>({tripId:id,distanceCovered:km,startTime:Date.parse(date+'T09:00:00+05:30')});
test('three calendar months clamp month ends and use IST midnight',()=>{assert.equal(shiftMonth('2026-05-31',-3),'2026-02-28');assert.equal(shiftMonth('2024-05-31',-3),'2024-02-29');assert.equal(calendarWindow(now).min,'2026-07-23');assert(inDownloadWindow('2026-07-23',now));assert(!inDownloadWindow('2026-07-22',now));assert(!inDownloadWindow('2026-10-24',now));assert.equal(calendarWindow(Date.parse('2026-10-31T18:30:00Z')).month,'2026-11');assert.equal(tripDate('23072602'),'2026-07-23');assert.equal(tripDate('31022601'),'');});
test('time range applies to exact IST trip start, including end minute',()=>{assert(rangeContains(Date.parse('2026-10-23T08:30:00+05:30'),'2026-10-23','2026-10-23','2026-10-23','08:30','10:00'));assert(!rangeContains(Date.parse('2026-10-23T08:29:59+05:30'),'2026-10-23','2026-10-23','2026-10-23','08:30','10:00'));assert(rangeContains(Date.parse('2026-10-23T10:00:59+05:30'),'2026-10-23','2026-10-23','2026-10-23','08:30','10:00'));});
test('vehicle identities deduplicate shared vehicles without exposing plate or VIN',()=>{assert.equal(vehicleIdentity(c,{registrationNumber:'MH 01 AB 1234',vin:'token1'}),vehicleIdentity(c,{registrationNumber:'MH01AB1234',vin:'token2'}));assert.notEqual(vehicleIdentity(c,{registrationNumber:'MH01AB1234'}),vehicleIdentity(c,{registrationNumber:'MH01AB5678'}));assert.equal(maskRegistration('MH01AB1234'),'MH •••• 1234');assert.equal(maskRegistration('1234'),'••••');});
test('monthly totals deduplicate retries, correct distances and ignore stale writes and other months',async()=>{const store=new MemoryStore(c),board=new Leaderboard(c,store);await board.register(vehicle);await board.observe(vehicle,'2026-10-01',[trip('01102601',12),trip('01102602',8),trip('30092601',99,'2026-09-30')],100);await board.observe(vehicle,'2026-10-01',[trip('01102601',12),trip('01102602',8)],100);assert.equal((await board.read()).entries[0].km,20);await board.observe(vehicle,'2026-10-01',[trip('01102601',10),trip('01102602',8)],200);await board.observe(vehicle,'2026-10-01',[trip('01102601',30)],150);const result=await board.read();assert.equal(result.entries[0].km,18);assert.equal(result.entries[0].daysSynced,1);assert.equal(result.entries[0].registration,'MH •••• 1234');assert(!JSON.stringify(result).includes(vehicle.registration));assert(!JSON.stringify(result).includes('private-id'));assert.equal(result.own.length,0);});
test('ranking is per vehicle, privacy persists on re-enrolment, month rollover starts at zero',async()=>{const store=new MemoryStore(c),board=new Leaderboard(c,store),other={...vehicle,id:'private-b',boardId:'vehicle-b',registration:'MH02CD4567'};await board.register(vehicle);await board.register(other);await board.observe(vehicle,'2026-10-01',[trip('01102601',10)],100);await board.observe(other,'2026-10-01',[trip('01102601',25)],100);let data=await board.read([vehicle]);assert.equal(data.participants,2);assert.equal(data.entries[0].id,other.boardId);assert.equal(data.own[0].rank,2);await board.visibility(vehicle,true);await board.register(vehicle);data=await board.read();assert.equal(data.entries.find(e=>e.id===vehicle.boardId).registration,vehicle.registration);await board.visibility(vehicle,false);assert(!JSON.stringify(await board.read()).includes(vehicle.registration));const next=new Leaderboard({...c,now:()=>Date.parse('2026-11-01T00:00:00Z')},store);assert.equal((await next.read()).participants,0);await next.register(vehicle);assert.equal((await next.read()).entries[0].km,0);});
test('concurrent trip updates retain all kilometres and exclude malformed distances',async()=>{const store=new MemoryStore(c),board=new Leaderboard(c,store);await board.register(vehicle);await Promise.all(Array.from({length:20},(_,i)=>board.observe(vehicle,'2026-10-01',[trip(String(i),i)],100+i,false)));await board.observe(vehicle,'2026-10-01',[trip('bad',-1),trip('nan','oops'),trip('nil',null)],200,false);assert.equal((await board.read()).entries[0].km,190);});
test('local leaderboard survives restart while auth sessions remain temporary',async()=>{const dir=await mkdtemp(tmpdir()+'/atlas-board-'),path=pathToFileURL(dir+'/leaderboard.enc');try{const store=new LocalStore(c,path),board=new Leaderboard(c,store);await board.register(vehicle);await board.observe(vehicle,'2026-10-01',[trip('01102601',42)],100);await store.set('session:example','private-session',600);const restored=new LocalStore(c,path);const data=await new Leaderboard(c,restored).read();assert.equal(data.entries[0].km,42);assert.equal(await restored.get('session:example'),null);}finally{await rm(dir,{recursive:true,force:true});}});

test('a fresh complete day snapshot removes withdrawn trips without stale resurrection',async()=>{const store=new MemoryStore(c),board=new Leaderboard(c,store);await board.register(vehicle);await board.observe(vehicle,'2026-10-01',[trip('01102601',12),trip('01102602',8)],100);await board.observe(vehicle,'2026-10-01',[trip('01102601',12)],200);assert.equal((await board.read()).entries[0].km,12);await board.observe(vehicle,'2026-10-01',[trip('01102602',8)],150);assert.equal((await board.read()).entries[0].km,12);});

test('fuel sums trip estimates, reports missing coverage and corrects/removes stale data',async()=>{
  const store=new MemoryStore(c),board=new Leaderboard(c,store);await board.register(vehicle);
  const a={...trip('a',100),fuelEconomy:10},b={...trip('b',100),fuelEconomy:'20'},missing=trip('c',50);
  await board.observe(vehicle,'2026-10-01',[a,b,missing],100);
  let row=(await board.read()).entries[0];assert.equal(row.fuelLitres,15);assert.equal(row.fuelCoveredKm,200);assert.equal(row.km,250);
  await board.observe(vehicle,'2026-10-01',[a,b,missing],100);assert.equal((await board.read()).entries[0].fuelLitres,15);
  await board.observe(vehicle,'2026-10-01',[{...a,fuelEconomy:20},missing],200);
  await board.observe(vehicle,'2026-10-01',[a,b,missing],150);
  row=(await board.read()).entries[0];assert.equal(row.km,150);assert.equal(row.fuelLitres,5);assert.equal(row.fuelCoveredKm,100);
  await board.observe(vehicle,'2026-10-01',[],300);row=(await board.read()).entries[0];assert.equal(row.km,0);assert.equal(row.fuelLitres,null);assert.equal(row.fuelCoveredKm,0);
});
test('invalid economies are unknown and legacy distance totals backfill without double counting',async()=>{
 const store=new MemoryStore(c),board=new Leaderboard(c,store);await board.register(vehicle);
 await store.boardUpdate('2026-10',vehicle.boardId,[['legacy',100000]],'2026-10-01',100,86400);
 assert.equal((await board.read()).entries[0].fuelLitres,null);
 await board.observe(vehicle,'2026-10-01',[{...trip('legacy',100),fuelEconomy:10}],100);
 let row=(await board.read()).entries[0];assert.equal(row.km,100);assert.equal(row.fuelLitres,10);
 const invalid=[null,'',0,-1,'nope',Infinity,true,[],1e-300].map((fuelEconomy,i)=>({...trip('invalid'+i,1),fuelEconomy}));
 await board.observe(vehicle,'2026-10-01',invalid,200);row=(await board.read()).entries[0];assert.equal(row.km,invalid.length);assert.equal(row.fuelLitres,null);assert.equal(row.fuelCoveredKm,0);
});
test('public nicknames validate, clear and survive privacy changes, re-enrolment and restart',async()=>{
 const dir=await mkdtemp(tmpdir()+'/atlas-nickname-'),path=pathToFileURL(dir+'/board.enc');
 try{const store=new LocalStore(c,path),board=new Leaderboard(c,store);await board.register(vehicle);
 await board.nickname(vehicle,'  Midnight Explorer  ');await board.visibility(vehicle,true);await board.register(vehicle);
 const restored=new Leaderboard(c,new LocalStore(c,path));let data=await restored.read([vehicle]);assert.equal(data.entries[0].nickname,'Midnight Explorer');assert.equal(data.own[0].nickname,'Midnight Explorer');assert.equal(data.entries[0].masked,false);
 for(const name of [null,{},'x'.repeat(41),'line\nfeed','hidden\u202eplate'])await assert.rejects(()=>restored.nickname(vehicle,name),e=>e.code==='INVALID_NICKNAME');
 await restored.nickname(vehicle,'');data=await restored.read();assert.equal(data.entries[0].nickname,'');assert.equal(data.entries[0].masked,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
