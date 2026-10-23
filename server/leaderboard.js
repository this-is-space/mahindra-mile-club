import {AppError,digest,seal,unseal} from './core.js';
import {calendarWindow,istDate,tripDate} from '../shared/dates.js';
import {timestamp} from '../shared/normalize.js';
const TTL=100*86400;
function fuelSummary(row){const covered=row.fuelMeters||0;return {fuelLitres:covered>0?(row.fuelMl||0)/1000:null,fuelCoveredKm:covered/1000};}

export function maskRegistration(value){const plate=String(value||'').replace(/[^a-z0-9]/gi,'').toUpperCase();if(!plate)return 'Not provided';return plate.length>6?plate.slice(0,2)+' •••• '+plate.slice(-4):'••••';}
export function vehicleIdentity(c,v){const registration=String(v.registrationNumber||'').replace(/[^a-z0-9]/gi,'').toUpperCase();return digest(c,'leaderboard-vehicle:'+(registration||v.vinPlainText||v.vin)).slice(0,24);}
export class Leaderboard{
  constructor(c,store){this.c=c;this.store=store;}
  now(){return this.c.now?.()??Date.now();}
  async register(vehicle){
    const key='leader-profile:'+vehicle.boardId,unlock=await this.store.lock(key);
    try{const previous=await this.store.get(key),old=previous?unseal(this.c,previous):{};
      await this.store.set(key,seal(this.c,{name:vehicle.name.slice(0,80),variant:vehicle.variant?.slice(0,80)||'',registration:vehicle.registration.slice(0,32),nickname:old.nickname||'',showRegistration:old.showRegistration===true}),365*86400);
    }finally{await unlock();}
    await this.store.boardUpdate(calendarWindow(this.now()).month,vehicle.boardId,[],null,0,TTL);
  }
  async visibility(vehicle,showRegistration){if(typeof showRegistration!=='boolean')throw new AppError('INVALID_VISIBILITY','Choose whether your vehicle number is public.');const key='leader-profile:'+vehicle.boardId,unlock=await this.store.lock(key);try{const raw=await this.store.get(key);if(!raw)throw new AppError('NOT_ENROLLED','Load your vehicles first.',409);const value=unseal(this.c,raw);value.showRegistration=showRegistration;await this.store.set(key,seal(this.c,value),365*86400);return {showRegistration};}finally{await unlock();}}
  async nickname(vehicle,nickname){
    if(typeof nickname!=='string')throw new AppError('INVALID_NICKNAME','Enter a nickname of up to 40 characters.');
    nickname=nickname.trim();
    if([...nickname].length>40||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(nickname))throw new AppError('INVALID_NICKNAME','Use up to 40 characters without control characters.');
    const key='leader-profile:'+vehicle.boardId,unlock=await this.store.lock(key);
    try{const raw=await this.store.get(key);if(!raw)throw new AppError('NOT_ENROLLED','Load your vehicles first.',409);const value=unseal(this.c,raw);value.nickname=nickname;await this.store.set(key,seal(this.c,value),365*86400);return {nickname};}finally{await unlock();}
  }
  async observe(vehicle,date,rows,fetchedAt,complete=true){
    const w=calendarWindow(this.now());if(date<w.start||date>w.today)return;
    const trips=[];for(const row of rows){const t=timestamp(row.startTime||row.startDate),day=t?istDate(t):tripDate(String(row.tripId));if(day!==date||day<w.start||day>w.today||!day)continue;const km=row.distanceCovered==null||row.distanceCovered===''?NaN:Number(row.distanceCovered);if(!Number.isFinite(km)||km<0||km>100000)continue;const economy=typeof row.fuelEconomy==='number'||typeof row.fuelEconomy==='string'?Number(row.fuelEconomy):NaN;
      const ml=Math.round(km/economy*1000),known=Number.isFinite(economy)&&economy>0&&Number.isSafeInteger(ml)&&ml>=0;
      trips.push([String(row.tripId),Math.round(km*1000),known?ml:0,known?Math.round(km*1000):0]);}
    await this.store.boardUpdate(w.month,vehicle.boardId,trips,complete?date:null,fetchedAt,TTL);
  }
  async read(owned=[]){const window=calendarWindow(this.now()),result=await this.store.boardRead(window.month,50);const entries=await Promise.all(result.rows.map(async(row,index)=>{const raw=await this.store.get('leader-profile:'+row.id);if(!raw)return null;const profile=unseal(this.c,raw);return {id:row.id,rank:index+1,vehicle:profile.name,nickname:profile.nickname||'',variant:profile.variant,registration:profile.showRegistration?profile.registration||'Not provided':maskRegistration(profile.registration),masked:!profile.showRegistration,km:row.meters/1000,...fuelSummary(row),updatedAt:row.updatedAt,daysSynced:row.daysSynced};}));
    const own=await Promise.all(owned.map(async v=>{const raw=await this.store.get('leader-profile:'+v.boardId);const p=raw?unseal(this.c,raw):{};const row=await this.store.boardEntry(window.month,v.boardId);return {vehicle:v.id,boardId:v.boardId,showRegistration:p.showRegistration===true,nickname:p.nickname||'',rank:row.rank,km:row.meters/1000,...fuelSummary(row),daysSynced:row.daysSynced,updatedAt:row.updatedAt};}));
    return {...window,entries:entries.filter(Boolean),participants:result.count,own};
  }
}
