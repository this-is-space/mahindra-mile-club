export const number=value=>value==null||value===''||!Number.isFinite(Number(value))?null:Number(value);
export function timestamp(value){const n=number(value);if(n!=null)return Math.trunc(n>1e11?n:n*1000);const parsed=Date.parse(value);return Number.isFinite(parsed)?parsed:null;}
export function coordinate(lat,lon){lat=number(lat);lon=number(lon);return lat!=null&&lon!=null&&Math.abs(lat)<=90&&Math.abs(lon)<=180&&(lat||lon)?[lat,lon]:null;}
export function decodeRoute(encoded){
  let position=0;const values=[0,0,0],points=[];
  try{while(position<encoded.length){for(let axis=0;axis<3;axis++){let result=0,shift=0,chunk;do{if(position>=encoded.length)throw Error();chunk=encoded.charCodeAt(position++)-63;if(chunk<0||chunk>63||shift>30)throw Error();result|=(chunk&31)<<shift;shift+=5;}while(chunk>=32);values[axis]+=(result&1)?~(result>>1):result>>1;}const p=coordinate(values[0]/1e5,values[1]/1e5);if(p)points.push(p);}return points;}catch{return [];}
}
function distance(a,b){const r=Math.PI/180,dlat=(b[0]-a[0])*r,dlon=(b[1]-a[1])*r;return 12742*Math.asin(Math.min(1,Math.sqrt(Math.sin(dlat/2)**2+Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dlon/2)**2)));}
export function normalizeRoute(model={}){
  const packets=[...(model.tripRouteCoordinates||[])].sort((a,b)=>(timestamp(a.timeStamp)||0)-(timestamp(b.timeStamp)||0));
  const points=[],samples=[],stops=[];let invalidPoints=0,previous;
  for(const packet of packets){const geo=packet.geoLocation||{},lat=Array.isArray(geo.latitude)?geo.latitude:geo.latitude==null?[]:[geo.latitude],lon=Array.isArray(geo.longitude)?geo.longitude:geo.longitude==null?[]:[geo.longitude];invalidPoints+=Math.abs(lat.length-lon.length);const locations=[];
    for(let i=0;i<Math.min(lat.length,lon.length);i++){const p=coordinate(lat[i],lon[i]);if(p)locations.push(p);else invalidPoints++;}if(!locations.length)continue;
    const t=timestamp(packet.timeStamp);let speed=null;
    if(previous&&t&&previous.t){const seconds=(t-previous.t)/1000;if(seconds>0&&seconds<=120){const chain=[previous.point,...locations];let km=0;for(let i=1;i<chain.length;i++)km+=distance(chain[i-1],chain[i]);speed=Math.round(km*3600/seconds*10)/10;if(speed>250)speed=null;}}
    const index=samples.length;for(const p of locations)points.push([...p,index]);
    samples.push({t,speed,altitude:number(geo.altitude),gpsSpeedRaw:number(geo.gpsSpeed),point:points.length-1,signals:Object.fromEntries((packet.signalData||[]).map(s=>[String(s.signalId),s.signalValue]))});previous={t,point:locations.at(-1)};
  }
  for(const stop of model.stopOverCoordinates||[]){const geo=stop.gnssInfo||{},p=coordinate(geo.lat,geo.lon);if(p)stops.push({point:p,t:timestamp(stop.deviceTimeStamp||stop.timeStamp)});}
  return {points,samples,stops,invalidPoints,packetCount:packets.length,status:'complete'};
}
export function summary(record,route){
  const data={...record.summaryRaw,...record.detail},start=timestamp(data.startTime||data.startDate),end=timestamp(data.endTime);
  const date=start?new Date(start+19800000).toISOString().slice(0,10):record.date||'';
  const parts=String(data.tripDuration||'').split(':'),minutes=parts.length===2&&parts.every(p=>/^\d+$/.test(p))?Number(parts[0])*60+Number(parts[1]):null;
  const fallback=!route?.points.length?decodeRoute(data.tripRouteWithColorCode||''):[];
  const coverage=route?.points.length?'replay':fallback.length?'saved':route||record.routeStatus==='failed'?'missing':'pending';
  return {id:record.id,date,start,end,origin:data.startingPlace||'Unknown start',destination:data.destinationPlace||'Unknown destination',originAddress:data.srcPlace||'',destinationAddress:data.dstPlace||'',distance:number(data.distanceCovered),minutes,economy:number(data.fuelEconomy),avgSpeed:number(data.avgSpeed),topSpeed:number(data.topSpeed),eco:number(data.ecoScore),tag:data.tripTag,packetStatus:data.pktStatus,coverage,points:route?.points.length||fallback.length,packets:route?.packetCount||0,detailStatus:record.detailStatus||'pending',routeStatus:record.routeStatus||'pending',alerts:(data.alertSummaries||[]).reduce((n,g)=>n+Number(g.alertCount||0),0),stops:route?.stops.length||0};
}
export function normalizeTrip(record,model){
  const route=model?normalizeRoute(model):record.normalized&&record.normalized.summary.coverage!=='pending'?{points:record.normalized.summary.coverage==='saved'?[]:record.normalized.points,samples:record.normalized.samples,stops:record.normalized.stops,invalidPoints:record.normalized.invalidPoints,packetCount:record.normalized.packetCount,status:record.normalized.status}:null;
  const t=summary(record,route),details=record.detail||record.summaryRaw||{},alerts=[];
  for(const group of details.alertSummaries||[])for(const event of group.tripAlertDetails||[]){const g=event.gnssInfos||{};alerts.push({type:group.alertType,t:timestamp(event.timestamp),point:coordinate(g.lat,g.lon)});}
  const output={summary:t,...(route||{points:[],samples:[],stops:[],invalidPoints:0,packetCount:0,status:record.routeStatus||'pending'}),alerts:alerts.sort((a,b)=>(a.t||0)-(b.t||0)),details};
  if(!route?.points.length)output.points=decodeRoute(({...record.summaryRaw,...record.detail}).tripRouteWithColorCode||'').map(p=>[...p,null]);
  return output;
}
