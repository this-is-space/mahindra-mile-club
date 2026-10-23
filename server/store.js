import {AppError,id} from './core.js';

const RATE="local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return {n,redis.call('TTL',KEYS[1])}";
const LEASE="redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1]);redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',ARGV[1]);if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[4]) or redis.call('ZCARD',KEYS[2])>=tonumber(ARGV[5]) then return 0 end;redis.call('ZADD',KEYS[1],ARGV[2],ARGV[3]);redis.call('ZADD',KEYS[2],ARGV[2],ARGV[3]);redis.call('EXPIRE',KEYS[1],60);redis.call('EXPIRE',KEYS[2],60);return 1";
const RELEASE="redis.call('ZREM',KEYS[1],ARGV[1]);redis.call('ZREM',KEYS[2],ARGV[1]);return 1";
const UNLOCK="if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end";
const BOARD_UPDATE=`
redis.call('ZADD',KEYS[1],'NX',0,ARGV[1]); local delta=0; local fuelDelta=0; local coveredDelta=0; local stamp=tonumber(ARGV[4]); local present={}; local ids={};
for _,trip in ipairs(cjson.decode(ARGV[2])) do
 present[trip[1]]=true; table.insert(ids,trip[1]);
 local version=tonumber(redis.call('HGET',KEYS[2],'v:'..trip[1]) or '0');
 if stamp>=version then local old=tonumber(redis.call('HGET',KEYS[2],'t:'..trip[1]) or '0'); delta=delta+trip[2]-old;
 fuelDelta=fuelDelta+(trip[3] or 0)-tonumber(redis.call('HGET',KEYS[2],'fuel:'..trip[1]) or '0');
 coveredDelta=coveredDelta+(trip[4] or 0)-tonumber(redis.call('HGET',KEYS[2],'covered:'..trip[1]) or '0');
 redis.call('HSET',KEYS[2],'t:'..trip[1],trip[2],'v:'..trip[1],stamp,'fuel:'..trip[1],trip[3] or 0,'covered:'..trip[1],trip[4] or 0); end;
end;
if ARGV[3]~='' then
 local oldStamp=redis.call('HGET',KEYS[2],'day:'..ARGV[3]);
 if not oldStamp or stamp>=tonumber(oldStamp) then
  for _,tripId in ipairs(cjson.decode(redis.call('HGET',KEYS[2],'snapshot:'..ARGV[3]) or '[]')) do
   if not present[tripId] and stamp>=tonumber(redis.call('HGET',KEYS[2],'v:'..tripId) or '0') then
    delta=delta-tonumber(redis.call('HGET',KEYS[2],'t:'..tripId) or '0');
    fuelDelta=fuelDelta-tonumber(redis.call('HGET',KEYS[2],'fuel:'..tripId) or '0');
    coveredDelta=coveredDelta-tonumber(redis.call('HGET',KEYS[2],'covered:'..tripId) or '0');
    redis.call('HSET',KEYS[2],'t:'..tripId,0,'v:'..tripId,stamp,'fuel:'..tripId,0,'covered:'..tripId,0);
   end;
  end;
  if not oldStamp then redis.call('HINCRBY',KEYS[2],'daysSynced',1); end;
  redis.call('HSET',KEYS[2],'day:'..ARGV[3],stamp,'snapshot:'..ARGV[3],cjson.encode(ids));
 end;
end;
redis.call('HINCRBY',KEYS[2],'fuelMl',fuelDelta); redis.call('HINCRBY',KEYS[2],'fuelMeters',coveredDelta);
if delta~=0 then redis.call('ZINCRBY',KEYS[1],delta,ARGV[1]); end;
if stamp>tonumber(redis.call('HGET',KEYS[2],'updatedAt') or '0') then redis.call('HSET',KEYS[2],'updatedAt',stamp); end;
redis.call('EXPIRE',KEYS[1],ARGV[5]); redis.call('EXPIRE',KEYS[2],ARGV[5]); return 1;`;

export class RedisStore {
  constructor(c,fetcher=fetch){this.c=c;this.fetcher=fetcher;}
  async command(command){try{const r=await this.fetcher(this.c.redisURL,{method:'POST',headers:{Authorization:'Bearer '+this.c.redisToken,'Content-Type':'application/json'},body:JSON.stringify(command),signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error();const b=await r.json();if(b.error)throw Error();return b.result;}catch{throw new AppError('STORE_UNAVAILABLE','Session storage is unavailable. Please try again shortly.',503);}}
  get(key){return this.command(['GET','atlas:'+key]);}
  set(key,value,ttl){return this.command(['SET','atlas:'+key,value,'EX',ttl]);}
  del(key){return this.command(['DEL','atlas:'+key]);}
  async rate(key,limit,seconds){const [count,ttl]=await this.command(['EVAL',RATE,1,'atlas:rate:'+key,seconds]);if(count>limit)throw new AppError('RATE_LIMIT','Too many requests. Please wait before trying again.',429,Math.max(1,ttl));}
  async lease(account){const token=id(),keys=['atlas:active:'+account,'atlas:active:global'];const ok=await this.command(['EVAL',LEASE,2,...keys,Date.now(),Date.now()+45000,token,this.c.parallel,this.c.globalParallel]);if(!ok)throw new AppError('BUSY','Download slots are busy. Retrying shortly.',429,2);return ()=>this.command(['EVAL',RELEASE,2,...keys,token]);}
  async lock(key,seconds=45){const token=id(),ok=await this.command(['SET','atlas:lock:'+key,token,'EX',seconds,'NX']);if(!ok)throw new AppError('BUSY','This request is already running.',429,2);return ()=>this.command(['EVAL',UNLOCK,1,'atlas:lock:'+key,token]);}
  boardUpdate(month,id,trips,date,stamp,ttl){return this.command(['EVAL',BOARD_UPDATE,2,'atlas:board:'+month,'atlas:ledger:'+month+':'+id,id,JSON.stringify(trips),date||'',stamp,ttl]);}
  async boardEntry(month,id){const [rank,meters,meta]=await Promise.all([this.command(['ZREVRANK','atlas:board:'+month,id]),this.command(['ZSCORE','atlas:board:'+month,id]),this.command(['HMGET','atlas:ledger:'+month+':'+id,'updatedAt','daysSynced','fuelMl','fuelMeters'])]);return {id,rank:rank==null?null:Number(rank)+1,meters:Number(meters)||0,updatedAt:Number(meta[0])||null,daysSynced:Number(meta[1])||0,fuelMl:Number(meta[2])||0,fuelMeters:Number(meta[3])||0};}
  async boardRead(month,limit){const [ranked,count]=await Promise.all([this.command(['ZREVRANGE','atlas:board:'+month,0,limit-1,'WITHSCORES']),this.command(['ZCARD','atlas:board:'+month])]);const rows=[];for(let i=0;i<ranked.length;i+=2)rows.push({id:ranked[i],meters:Number(ranked[i+1])});for(let i=0;i<rows.length;i+=6)await Promise.all(rows.slice(i,i+6).map(async row=>{const meta=await this.command(['HMGET','atlas:ledger:'+month+':'+row.id,'updatedAt','daysSynced','fuelMl','fuelMeters']);row.updatedAt=Number(meta[0])||null;row.daysSynced=Number(meta[1])||0;row.fuelMl=Number(meta[2])||0;row.fuelMeters=Number(meta[3])||0;}));return {rows,count:Number(count)};}
}
// Only the explicitly local development server can instantiate this store.
// Vercel always requires Redis, including Preview deployments.
export class MemoryStore {
  constructor(c){if(!c.local)throw new Error('Memory sessions are local-only');this.c=c;this.values=new Map();this.leases=new Map();this.boards={};}
  async get(key){const entry=this.values.get(key);if(!entry||entry.expires<=Date.now()){this.values.delete(key);return null;}return entry.value;}
  async set(key,value,ttl){this.values.set(key,{value,expires:Date.now()+ttl*1000});return 'OK';}
  async del(key){this.values.delete(key);}
  async rate(key,limit,seconds){const name='rate:'+key,entry=this.values.get(name),current=entry&&entry.expires>Date.now()?entry:null,n=Number(current?.value||0)+1;this.values.set(name,{value:n,expires:current?.expires||Date.now()+seconds*1000});if(n>limit)throw new AppError('RATE_LIMIT','Too many requests. Please wait.',429,seconds);}
  async lease(account){const now=Date.now();for(const [k,v] of this.leases)if(v.expires<=now)this.leases.delete(k);if([...this.leases.values()].filter(v=>v.account===account).length>=this.c.parallel||this.leases.size>=this.c.globalParallel)throw new AppError('BUSY','Download slots are busy.',429,2);const token=id();this.leases.set(token,{account,expires:now+45000});return async()=>this.leases.delete(token);}
  async lock(key,seconds=45){const existing=this.values.get('lock:'+key);if(existing&&existing.expires>Date.now())throw new AppError('BUSY','Request already running.',429,2);const token=id();await this.set('lock:'+key,token,seconds);return async()=>{if(await this.get('lock:'+key)===token)await this.del('lock:'+key);};}
  async boardUpdate(month,id,trips,date,stamp,ttl){
    const board=this.boards[month]??={},row=board[id]??={id,meters:0,trips:{},days:{},updatedAt:null};
    row.dayTrips??={};row.fuelMl??=0;row.fuelMeters??=0;
    const update=(tripId,meters,fuelMl,fuelMeters)=>{const old=row.trips[tripId];if(stamp>=(old?.stamp||0)){row.meters+=meters-(old?.meters||0);row.fuelMl+=fuelMl-(old?.fuelMl||0);row.fuelMeters+=fuelMeters-(old?.fuelMeters||0);row.trips[tripId]={meters,fuelMl,fuelMeters,stamp};}};
    for(const [tripId,meters,fuelMl=0,fuelMeters=0] of trips)update(tripId,meters,fuelMl,fuelMeters);
    if(date&&stamp>=(row.days[date]||0)){const present=new Set(trips.map(t=>t[0]));for(const tripId of row.dayTrips[date]||[])if(!present.has(tripId))update(tripId,0,0,0);row.days[date]=stamp;row.dayTrips[date]=[...present];}
    row.updatedAt=Math.max(row.updatedAt||0,stamp)||null;row.expires=Date.now()+ttl*1000;
  }
  async boardRead(month,limit){const sorted=Object.values(this.boards[month]||{}).filter(r=>r.expires>Date.now()).sort((a,b)=>b.meters-a.meters||(a.id<b.id?1:-1));return {count:sorted.length,rows:sorted.slice(0,limit).map((r,i)=>({id:r.id,rank:i+1,meters:r.meters,fuelMl:r.fuelMl||0,fuelMeters:r.fuelMeters||0,updatedAt:r.updatedAt,daysSynced:Object.keys(r.days).length}))};}
  async boardEntry(month,id){return (await this.boardRead(month,Infinity)).rows.find(r=>r.id===id)||{id,rank:null,meters:0,updatedAt:null,daysSynced:0};}
}
