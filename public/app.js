'use strict';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const fmt = (value, digits = 1) => value == null || !Number.isFinite(value) ? '—' : value.toLocaleString('en-IN', {maximumFractionDigits: digits});
const time = value => value ? new Intl.DateTimeFormat('en-IN', {timeZone:'Asia/Kolkata', hour:'2-digit',minute:'2-digit',hour12:false}).format(value) : '—';
const dateLabel = (value, full = false) => value ? new Intl.DateTimeFormat('en-IN', {timeZone:'Asia/Kolkata',day:'numeric',month:full?'long':'short',...(full?{year:'numeric'}:{})}).format(typeof value === 'string' ? new Date(value+'T12:00:00+05:30') : value) : '—';
const duration = minutes => minutes == null ? '—' : minutes >= 60 ? `${Math.floor(minutes/60)}h ${Math.round(minutes%60)}m` : `${Math.round(minutes)}m`;
const coverageName = {replay:'GPS replay',saved:'Saved route',missing:'No route',pending:'Downloading'};
const alertNames = {2:'Engine idling',4:'Low fuel',5:'Low tyre pressure',7:'Tyre pressure leakage',9:'Engine started',10:'Engine stopped',12:'Door open',15:'Stolen vehicle alert',19:'Seat belt',40:'Engine started',41:'Engine stopped',72:'Battery drain warning'};
const eventName = event => event.type === 'stop' ? 'Recorded stop' : alertNames[event.type] || `Alert type ${event.type}`;
const state = {all:[],filtered:[],selected:null,detail:null,request:0,cache:new Map(),eventFilter:'all',packet:0,playing:false,frame:0,position:0};
let toastTimer;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4000);}
function error(message){$('errorBanner').textContent=message;$('errorBanner').hidden=!message;}
async function api(path){if(path==='/api/trips')return window.AtlasData.index();if(path.startsWith('/api/trips/'))return window.AtlasData.trip(decodeURIComponent(path.split('/').pop()));const response=await fetch(path);if(!response.ok)throw new Error(`Local export request failed (${response.status}).`);const data=await response.json();if(data.error)throw new Error(data.error);return data;}

const map = L.map('map',{zoomControl:false,preferCanvas:true,attributionControl:true,zoomSnap:.25,minZoom:2,maxZoom:20,maxBounds:[[-85,-180],[85,180]]}).setView([22,78],5);
L.control.zoom({position:'bottomleft'}).addTo(map);
L.control.scale({position:'bottomright',imperial:false}).addTo(map);
map.createPane('basemap');map.getPane('basemap').style.zIndex=180;
const baseRenderer=L.canvas({pane:'basemap'});
const offlineLabels=L.layerGroup();
let vectorLayer=null,basemapStyle='dark',routeLine=null,routeHalo=null;
try{const saved=localStorage.getItem('atlas-map-style');if(['dark','liberty','positron','offline'].includes(saved))basemapStyle=saved;}catch{}
api('/vendor/world.geojson').then(world=>{
  L.geoJSON(world,{pane:'basemap',renderer:baseRenderer,style:{color:'#3d5456',weight:1,fillColor:'#223438',fillOpacity:.8},interactive:false}).addTo(map);
  for(const feature of world.features){const p=feature.properties;if(p.LABEL_X!=null&&p.LABEL_Y!=null)L.marker([p.LABEL_Y,p.LABEL_X],{pane:'basemap',interactive:false,icon:L.divIcon({className:'country-label',html:esc(p.NAME),iconSize:[100,20],iconAnchor:[50,10]})}).addTo(offlineLabels);}
  if(basemapStyle==='offline'&&map.getZoom()<=7)offlineLabels.addTo(map);
  map.attributionControl.addAttribution('<a href="https://www.naturalearthdata.com" target="_blank" rel="noopener">Natural Earth</a>');
}).catch(()=>toast('Offline basemap unavailable; route geometry remains usable.'));
map.on('zoomend layeradd layerremove',()=>{const show=map.getZoom()<=7&&basemapStyle==='offline';if(show&&!map.hasLayer(offlineLabels))offlineLabels.addTo(map);else if(!show&&map.hasLayer(offlineLabels))map.removeLayer(offlineLabels);});
map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
function setMapStyle(style){
  basemapStyle=style;$('tileNotice').hidden=true;
  document.querySelectorAll('[data-map-style]').forEach(button=>{const active=button.dataset.mapStyle===style;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  try{localStorage.setItem('atlas-map-style',style);}catch{}
  if(style==='offline'){
    if(vectorLayer){map.removeLayer(vectorLayer);vectorLayer=null;}
    if(map.getZoom()<=7)offlineLabels.addTo(map);
  }else{
    if(map.hasLayer(offlineLabels))map.removeLayer(offlineLabels);
    try{
      if(vectorLayer)vectorLayer.getMaplibreMap().setStyle('https://tiles.openfreemap.org/styles/'+style);
      else{
        vectorLayer=L.maplibreGL({style:'https://tiles.openfreemap.org/styles/'+style,pane:'tilePane',maxZoom:20,interactive:false}).addTo(map);
        vectorLayer.getMaplibreMap().on('error',event=>{if(event.error?.name!=='AbortError')$('tileNotice').hidden=false;});
        vectorLayer.getMaplibreMap().on('styleimagemissing',event=>{
          if(event.id!=='circle-11')return;
          const pixels=new Uint8Array(11*11*4);
          for(let y=0;y<11;y++)for(let x=0;x<11;x++){const offset=(y*11+x)*4;pixels[offset]=pixels[offset+1]=pixels[offset+2]=255;pixels[offset+3]=Math.max(0,Math.min(255,128+(4-Math.hypot(x-5,y-5))*32));}
          vectorLayer.getMaplibreMap().addImage('circle-11',{width:11,height:11,data:pixels},{sdf:true});
        });
        vectorLayer.getMaplibreMap().on('idle',()=>{$('tileNotice').hidden=true;});
      }
    }catch(e){$('tileNotice').hidden=false;}
  }
  const light=['liberty','positron'].includes(style);
  routeLine?.setStyle({color:light?'#087c64':'#a6edca',weight:light?4:3});
  routeHalo?.setStyle({color:light?'#ffffff':'#0c3029',opacity:light?.85:.6});
}
document.querySelectorAll('[data-map-style]').forEach(button=>button.onclick=()=>setMapStyle(button.dataset.mapStyle));
window.addEventListener('atlas:data',()=>setMapStyle(basemapStyle),{once:true});
const routeLayer=L.featureGroup().addTo(map), eventLayer=L.layerGroup().addTo(map);
let cursor=null, routeBounds=null;
function fitRoute(){if(routeBounds?.isValid())map.fitBounds(routeBounds,{padding:[55,65],maxZoom:16,animate:false});}
$('fitButton').onclick=fitRoute;
function expandMap(expanded){document.body.classList.toggle('map-expanded',expanded);$('expandMap').textContent=expanded?'Close expanded view ↙':'Expand map ↗';$('expandMap').setAttribute('aria-pressed',String(expanded));requestAnimationFrame(()=>{map.invalidateSize();fitRoute();});}
$('expandMap').onclick=()=>expandMap(!document.body.classList.contains('map-expanded'));
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&document.body.classList.contains('map-expanded'))expandMap(false);});
new ResizeObserver(()=>map.invalidateSize()).observe($('map'));

async function load(reset = false){
  $('reloadButton').disabled=true;error('');
  try{
    const data=await api('/api/trips');state.all=data.trips;
    if(reset){state.cache.clear();state.selected=null;}
    const dates=state.all.map(t=>t.date).filter(Boolean).sort();
    state.minDate=dates[0]||'';state.maxDate=dates.at(-1)||'';
    for(const id of ['fromDate','toDate']){$(id).min=state.minDate;$(id).max=state.maxDate;}
    $('datasetLabel').textContent=`${data.trips.length} trips · ${dateLabel(state.minDate)} – ${dateLabel(state.maxDate,true)} · Synced Adrenox trips`;
    const preset=document.querySelector('[data-range].active')?.dataset.range;if(reset||!$('fromDate').value)setRange('all');else if(preset)setRange(preset);else applyFilters();
    
  }catch(e){error(e.message);}finally{$('reloadButton').disabled=false;}
}
function setRange(preset){
  let start=state.minDate;
  if(preset!=='all' && state.maxDate){const d=new Date(state.maxDate+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-Number(preset)+1);start=d.toISOString().slice(0,10);}
  $('fromDate').value=start;$('toDate').value=state.maxDate;$('filterFromTime').value='00:00';$('filterToTime').value='23:59';
  document.querySelectorAll('[data-range]').forEach(b=>{b.classList.toggle('active',b.dataset.range===preset);b.setAttribute('aria-pressed',String(b.dataset.range===preset));});
  applyFilters();
}
function applyFilters(){
  const query=$('search').value.trim().toLowerCase(), from=$('fromDate').value,to=$('toDate').value,coverage=$('coverageFilter').value;
  if(from && to && from>to){error('The start date must be on or before the end date.');return;}
  error('');window.AtlasCalendar?.rangeLabel('filter');
  state.filtered=state.all.filter(t=>(!window.AtlasCalendar||window.AtlasCalendar.rangeContains(t.start,t.date,from,to,$('filterFromTime').value,$('filterToTime').value))&&(!from||t.date>=from)&&(!to||t.date<=to)&&(coverage==='all'||t.coverage===coverage)&&(!query||[t.origin,t.destination,t.originAddress,t.destinationAddress,t.id].some(x=>x.toLowerCase().includes(query))));
  const sort=$('sort').value;state.filtered.sort((a,b)=>sort==='oldest'?(a.start||0)-(b.start||0):sort==='longest'?(b.distance||0)-(a.distance||0):sort==='duration'?(b.minutes||0)-(a.minutes||0):(b.start||0)-(a.start||0));
  renderTotals();renderList();renderDailyChart();
  if(!state.filtered.length){clearSelection();return;}
  if(!state.filtered.some(t=>t.id===state.selected))selectTrip(state.filtered[0].id);
}
function renderTotals(){
  const rows=state.filtered, validDistance=rows.filter(t=>t.distance!=null), distance=validDistance.reduce((n,t)=>n+t.distance,0), durations=rows.filter(t=>t.minutes!=null), minutes=durations.reduce((n,t)=>n+t.minutes,0);
  const fuelRows=rows.filter(t=>t.economy>0&&t.distance>0),fuelDistance=fuelRows.reduce((n,t)=>n+t.distance,0),fuel=fuelRows.reduce((n,t)=>n+t.distance/t.economy,0);
  const replay=rows.filter(t=>t.coverage==='replay').length,saved=rows.filter(t=>t.coverage==='saved').length;
  $('totalDistance').innerHTML=`${validDistance.length?fmt(distance):'—'}<small>km</small>`;
  $('distanceNote').textContent=`${rows.length} trips · ${new Set(rows.map(t=>t.date)).size} active days${validDistance.length<rows.length?' · missing distances excluded':''}`;
  $('totalTime').innerHTML=durations.length?`${fmt(Math.floor(minutes/60),0)}<small>h</small> ${minutes%60}<small>m</small>`:'—';
  $('totalEconomy').innerHTML=`${fuel>0?fmt(fuelDistance/fuel):'—'}<small>km/l</small>`;
  $('economyNote').textContent=fuelRows.length?`Estimated ${fmt(fuel)} L · ${fuelRows.length} trips with economy`:'No positive fuel-economy readings';
  $('totalCoverage').innerHTML=`${rows.length?Math.round((replay+saved)/rows.length*100):'—'}<small>% mapped</small>`;
  $('coverageNote').textContent=`${replay} replay · ${saved} saved · ${rows.filter(t=>t.coverage==='missing').length} unavailable · ${rows.filter(t=>t.coverage==='pending').length} pending`;
  $('tripCount').textContent=rows.length;$('filterCount').textContent=`Showing ${rows.length} of ${state.all.length} journeys`;
  $('csvButton').disabled=!rows.length;
}
function renderList(){
  let lastDate='';
  $('tripList').innerHTML=state.filtered.map(t=>{
    const heading=lastDate!==t.date?`<div class="day-heading"><span>${esc(dateLabel(t.date,true))}</span></div>`:'';lastDate=t.date;
    return `${heading}<button class="trip-card ${t.id===state.selected?'active':''}" data-trip="${esc(t.id)}" aria-pressed="${t.id===state.selected}" aria-label="${esc(t.origin)} to ${esc(t.destination)}, ${esc(dateLabel(t.date))}, ${fmt(t.distance)} kilometres"><div class="trip-card-top"><span>${time(t.start)} <span class="muted">–</span> ${time(t.end)}</span><span><i class="mini-status ${t.coverage}"></i>${t.routeStatus==='failed'?'Retry needed':coverageName[t.coverage]}</span></div><div class="places"><span class="origin-dot"></span><span class="place-text">${esc(t.origin)}</span><span class="dest-dot"></span><span class="place-text">${esc(t.destination)}</span></div><div class="trip-card-bottom"><strong>${fmt(t.distance)} <span style="font-size:9px">km</span></strong><span>· ${duration(t.minutes)}</span>${t.packetStatus===1?'<span class="chip">In progress*</span>':''}</div></button>`;
  }).join('') || '<div class="empty-state"><strong>No journeys found</strong>Try another place or reset your filters.</div>';
}
$('tripList').onclick=event=>{const button=event.target.closest('[data-trip]');if(button)selectTrip(button.dataset.trip);};
function renderDailyChart(){
  const sums=new Map();for(const t of state.filtered)sums.set(t.date,(sums.get(t.date)||0)+(t.distance||0));
  const dates=[...sums.keys()].sort();
  if(!dates.length){$('dailyChart').innerHTML='<div class="empty-chart">No trips in this range</div>';$('chartStart').textContent='—';$('chartEnd').textContent='—';return;}
  const days=[];let d=new Date(dates[0]+'T12:00:00Z'),end=new Date(dates.at(-1)+'T12:00:00Z');
  while(d<=end){const key=d.toISOString().slice(0,10);days.push({date:key,distance:sums.get(key)||0});d.setUTCDate(d.getUTCDate()+1);if(days.length>1500)break;}
  const max=Math.max(...days.map(x=>x.distance),1),selected=state.all.find(t=>t.id===state.selected);
  $('dailyChart').innerHTML=days.map(x=>`<button class="daily-bar ${selected?.date===x.date?'selected':''}" style="--height:${Math.max(2,x.distance/max*100)}%" data-date="${x.date}" title="${esc(dateLabel(x.date))} · ${fmt(x.distance)} km" aria-label="Filter ${esc(dateLabel(x.date,true))}, ${fmt(x.distance)} kilometres" ${sums.has(x.date)?'':'disabled'}></button>`).join('');
  $('chartStart').textContent=dateLabel(dates[0]);$('chartEnd').textContent=dateLabel(dates.at(-1));
}
$('dailyChart').onclick=event=>{const b=event.target.closest('[data-date]');if(b){$('fromDate').value=b.dataset.date;$('toDate').value=b.dataset.date;clearPreset();applyFilters();}};
function clearPreset(){document.querySelectorAll('[data-range]').forEach(b=>{b.classList.remove('active');b.setAttribute('aria-pressed','false');});}

async function selectTrip(id){
  pause();const request=++state.request;state.selected=id;state.detail=null;renderList();renderDailyChart();
  routeLayer.clearLayers();eventLayer.clearLayers();routeBounds=null;cursor=null;
  $('playButton').disabled=true;$('scrubber').disabled=true;$('gpxButton').disabled=true;$('jsonButton').disabled=true;
  $('selectedTitle').textContent='Loading journey…';$('mapEmpty').hidden=true;$('tripMetrics').innerHTML='';
  $('playbackTime').textContent='Loading replay…';$('playbackProgress').textContent='—';$('currentSpeed').textContent='—';$('scrubber').value=0;
  try{
    const data=state.cache.get(id)||await api('/api/trips/'+encodeURIComponent(id));
    if(request!==state.request)return;state.cache.set(id,data);state.detail=data;state.eventFilter='all';state.packet=0;state.position=0;
    renderSelected();
  }catch(e){if(request===state.request){clearSelection();error(e.message);}}
}
function clearSelection(){
  pause();state.request++;state.selected=null;state.detail=null;routeLayer.clearLayers();eventLayer.clearLayers();cursor=null;routeBounds=null;
  $('selectedDate').textContent='YOUR JOURNEYS';$('selectedTitle').textContent='Select a trip to explore';$('tripMetrics').innerHTML='';
  $('mapEmpty').hidden=false;$('routeBadge').textContent='NO JOURNEY SELECTED';$('playButton').disabled=true;$('scrubber').disabled=true;$('gpxButton').disabled=true;$('jsonButton').disabled=true;
  $('playbackTime').textContent='No journey selected';$('playbackProgress').textContent='—';$('currentSpeed').textContent='—';$('scrubber').value=0;
  $('speedChart').innerHTML='<div class="empty-chart">Choose a trip to see its speed profile.</div>';$('speedStart').textContent='—';$('speedEnd').textContent='—';$('journeyNotes').innerHTML='';$('eventCount').textContent=0;$('eventFilters').innerHTML='';$('eventsList').innerHTML='<div class="empty-state">No journey selected</div>';$('coverageDetails').innerHTML='<p>Select a journey to inspect its data.</p>';$('rawFields').innerHTML='';
}
function renderSelected(){
  const d=state.detail,t=d.summary;
  $('selectedDate').textContent=`${dateLabel(t.date,true)}  ·  ${time(t.start)} – ${time(t.end)} IST  ·  TRIP ${t.id}`;
  $('selectedTitle').innerHTML=`${esc(t.origin)} <span class="arrow">→</span> ${esc(t.destination)}`;
  $('routeBadge').textContent=t.coverage==='replay'?`${fmt(d.points.length,0)} GPS POINTS · ${fmt(d.samples.length,0)} PACKETS`:t.coverage==='saved'?'SAVED ROUTE · NO REPLAY TIMING':t.coverage==='pending'?'ROUTE DOWNLOADING':'ROUTE NOT AVAILABLE';
  const metrics=[['Distance',fmt(t.distance),'km'],['Duration',duration(t.minutes),''],['Fuel economy',fmt(t.economy),'km/l'],['Avg. speed',fmt(t.avgSpeed,0),'km/h'],['Top speed',fmt(t.topSpeed,0),'km/h'],['Eco score',fmt(t.eco,0),'/ 100']];
  $('tripMetrics').innerHTML=metrics.map(([label,value,unit])=>`<div class="trip-metric"><div class="label">${label}</div><strong>${value}</strong><small>${unit}</small></div>`).join('');
  $('gpxButton').disabled=!d.points.length;$('jsonButton').disabled=false;
  drawRoute();renderSpeedChart();renderEvents();renderCoverage();
  const note=t.packetStatus===1?'This trip was marked in progress when exported. Statistics may be incomplete.':t.coverage==='saved'?'A saved route is available, but replay packets and their timestamps are missing.':t.coverage==='missing'?'This trip has no route coordinates in the export. Summary values remain available.':'Route follows recorded GPS points. Replay uses packet timestamps; GPS speed is estimated, while the trip metrics above are reported by Adrenox.';
  $('journeyNotes').innerHTML=`${icon('info')}<div>${esc(note)}${t.eco===0?' <strong>Eco score: 0 as reported.</strong>':''}</div>`;
  $('playButton').disabled=!d.samples.length;$('scrubber').disabled=!d.samples.length;
  if(d.samples.length)seek(0);else{$('playbackTime').textContent=t.coverage==='saved'?'Saved path only · replay unavailable':'Replay unavailable';$('playbackProgress').textContent='—';$('currentSpeed').textContent='—';}
}
function drawRoute(){
  const d=state.detail;routeLayer.clearLayers();eventLayer.clearLayers();cursor=null;routeBounds=null;
  $('mapEmpty').hidden=!!d.points.length;
  if(!d.points.length){map.setView([22,78],5,{animate:false});return;}
  const latlngs=d.points.map(p=>[p[0],p[1]]);routeBounds=L.latLngBounds(latlngs);
  let segments=[],segment=[],previousPacket=null;
  for(const p of d.points){const packet=p[2]==null?null:d.samples[p[2]];if(packet&&previousPacket&&packet!==previousPacket&&packet.t-previousPacket.t>120000){if(segment.length)segments.push(segment);segment=[];}segment.push([p[0],p[1]]);previousPacket=packet;}
  if(segment.length)segments.push(segment);
  const light=['liberty','positron'].includes(basemapStyle);
  routeHalo=L.polyline(segments,{color:light?'#ffffff':'#0c3029',weight:8,opacity:light?.85:.6,lineCap:'round',interactive:false}).addTo(routeLayer);
  routeLine=L.polyline(segments,{color:light?'#087c64':'#a6edca',weight:light?4:3,opacity:1,lineCap:'round',smoothFactor:.8,interactive:false}).addTo(routeLayer);
  const endpoint=(point,label,finish=false)=>L.marker(point,{icon:L.divIcon({className:'endpoint-icon'+(finish?' finish':''),html:finish?'B':'A',iconSize:[24,24],iconAnchor:[12,12]})}).bindPopup(esc(label)).bindTooltip(esc(label),{permanent:true,direction:finish?'right':'left',offset:[finish?14:-14,0],className:'endpoint-label'}).addTo(routeLayer);
  endpoint(latlngs[0],`Start · ${d.summary.origin}`);endpoint(latlngs.at(-1),`Finish · ${d.summary.destination}`,true);
  for(const stop of d.stops)L.circleMarker(stop.point,{radius:4,color:'#19362e',weight:2,fillColor:'#f4b573',fillOpacity:1}).bindPopup(`Recorded stop · ${time(stop.t)} IST`).addTo(routeLayer);
  fitRoute();
}
function pause(){state.playing=false;cancelAnimationFrame(state.frame);$('playButton').textContent='▶';$('playButton').setAttribute('aria-label','Play journey');}
function seek(index){
  const d=state.detail;if(!d?.samples.length)return;
  state.packet=Math.max(0,Math.min(d.samples.length-1,Math.round(index)));const s=d.samples[state.packet],p=d.points[s.point];
  if(!cursor)cursor=L.marker([p[0],p[1]],{icon:L.divIcon({className:'cursor-icon',iconSize:[14,14],iconAnchor:[7,7]}),interactive:false,zIndexOffset:1000}).addTo(routeLayer);else cursor.setLatLng([p[0],p[1]]);
  $('scrubber').value=d.samples.length>1?Math.round(state.packet/(d.samples.length-1)*1000):0;
  $('playbackTime').textContent=`${time(s.t)} IST · recorded packet`;$('playbackProgress').textContent=`${fmt(state.packet+1,0)} / ${fmt(d.samples.length,0)}`;$('currentSpeed').textContent=fmt(s.speed,0);
  const chartCursor=$('speedCursor');if(chartCursor){const x=chartX(s.t,state.packet);chartCursor.setAttribute('x1',x);chartCursor.setAttribute('x2',x);}
}
$('playButton').onclick=()=>{
  if(state.playing){pause();return;}const d=state.detail;if(!d?.samples.length)return;
  if(state.packet>=d.samples.length-1){state.position=0;seek(0);}else state.position=state.packet;
  state.playing=true;$('playButton').textContent='Ⅱ';$('playButton').setAttribute('aria-label','Pause journey');let last=performance.now();
  const tick=now=>{if(!state.playing)return;state.position+=(now-last)/60000*Math.max(1,d.samples.length-1)*Number($('playbackRate').value);last=now;seek(state.position);if(state.position>=d.samples.length-1){pause();return;}state.frame=requestAnimationFrame(tick);};state.frame=requestAnimationFrame(tick);
};
$('scrubber').oninput=event=>{pause();seek(Number(event.target.value)/1000*((state.detail?.samples.length||1)-1));};
function chartX(t,index){const samples=state.detail?.samples||[],start=samples[0]?.t,end=samples.at(-1)?.t;return 25+((end>start&&t!=null)?(t-start)/(end-start):index/Math.max(1,samples.length-1))*365;}
function renderSpeedChart(){
  const samples=state.detail.samples,valid=samples.filter(s=>s.speed!=null);$('speedStart').textContent=time(samples[0]?.t);$('speedEnd').textContent=time(samples.at(-1)?.t);
  if(!valid.length){$('speedChart').innerHTML='<div class="empty-chart">Not enough timed GPS packets for a speed profile.</div>';return;}
  const max=Math.max(20,Math.ceil(Math.max(...valid.map(s=>s.speed))/20)*20);
  let paths=[],path=[];
  samples.forEach((s,i)=>{if(s.speed==null){if(path.length)paths.push(path);path=[];}else path.push([chartX(s.t,i),95-s.speed/max*80]);});if(path.length)paths.push(path);
  const line=paths.map(p=>'<path d="M'+p.map(v=>v.map(n=>n.toFixed(2)).join(',')).join(' L')+'" fill="none" stroke="#80d7df" stroke-width="1.4"/>').join('');
  const area=paths.map(p=>'<path d="M'+p[0][0]+',95 L'+p.map(v=>v.join(',')).join(' L')+' L'+p.at(-1)[0]+',95 Z" fill="url(#speedFill)"/>').join('');
  $('speedChart').innerHTML=`<svg viewBox="0 0 400 106" preserveAspectRatio="none" role="img" aria-label="Estimated GPS speed across this trip"><defs><linearGradient id="speedFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#71cbd3" stop-opacity=".3"/><stop offset="100%" stop-color="#71cbd3" stop-opacity=".02"/></linearGradient></defs><text x="0" y="18">${max}</text><text x="10" y="98">0</text>${area}${line}<line id="speedCursor" x1="25" x2="25" y1="7" y2="98" stroke="#c8f6db" stroke-width="1" stroke-dasharray="3 3"/></svg>`;
}
$('speedChart').onclick=event=>{const samples=state.detail?.samples;if(!samples?.length)return;const rect=$('speedChart').getBoundingClientRect(),fraction=Math.max(0,Math.min(1,((event.clientX-rect.left)/rect.width*400-25)/365));const first=samples[0].t,last=samples.at(-1).t;let nearest=Math.round(fraction*(samples.length-1));if(first&&last>first){const target=first+fraction*(last-first);nearest=samples.reduce((best,s,i)=>Math.abs(s.t-target)<Math.abs(samples[best].t-target)?i:best,0);}pause();seek(nearest);};
function allEvents(){const d=state.detail;return d?[...d.alerts,...d.stops.map(s=>({...s,type:'stop'}))].sort((a,b)=>(a.t||0)-(b.t||0)):[];}
function renderEvents(){
  const events=allEvents();$('eventCount').textContent=events.length;
  const counts=new Map();events.forEach(e=>counts.set(String(e.type),(counts.get(String(e.type))||0)+1));
  $('eventFilters').innerHTML=`<button class="event-chip ${state.eventFilter==='all'?'active':''}" data-event-filter="all">All ${events.length}</button>`+[...counts].map(([type,count])=>`<button class="event-chip ${state.eventFilter===type?'active':''}" data-event-filter="${esc(type)}">${esc(eventName({type}))} ${count}</button>`).join('');
  const filtered=events.map((e,index)=>({...e,index})).filter(e=>state.eventFilter==='all'||String(e.type)===state.eventFilter);
  $('eventsList').innerHTML=filtered.map(e=>`<button class="event-row" data-event="${e.index}" ${e.point?'':'disabled'}><span class="event-time">${time(e.t)}</span><span class="event-type">${esc(eventName(e))}</span><span class="event-map">${e.point?'Locate on map ↗':'No location'}</span></button>`).join('')||'<div class="empty-state">No recorded events for this journey.</div>';
}
$('eventFilters').onclick=event=>{const b=event.target.closest('[data-event-filter]');if(b){state.eventFilter=b.dataset.eventFilter;renderEvents();}};
$('eventsList').onclick=event=>{const b=event.target.closest('[data-event]');if(!b)return;const e=allEvents()[Number(b.dataset.event)];if(!e?.point)return;eventLayer.clearLayers();L.circleMarker(e.point,{radius:8,color:'#f4b573',weight:2,fillColor:'#f4b573',fillOpacity:.3}).bindPopup(`${esc(eventName(e))}<br>${time(e.t)} IST`).addTo(eventLayer).openPopup();map.setView(e.point,Math.max(14,map.getZoom()),{animate:false});$('map').scrollIntoView({behavior:'smooth',block:'center'});};
function renderCoverage(){
  const d=state.detail,t=d.summary;
  let gaps=0;for(let i=1;i<d.samples.length;i++)if(d.samples[i].t-d.samples[i-1].t>120000)gaps++;
  const message=t.coverage==='replay'?'Replay coordinates are available. Each timestamp describes a packet containing several locations. Playback displays the last coordinate in each packet.':t.coverage==='saved'?'The trip-detail response contains an encoded route. Its geometry is shown, but no timestamps or playback telemetry are available.':'The export contains no replay coordinates or saved route for this trip. A straight line between endpoints is not substituted for a driven route.';
  $('coverageDetails').innerHTML=`<div class="coverage-grid"><div class="coverage-item"><strong>${fmt(d.points.length,0)}</strong>GPS coordinates</div><div class="coverage-item"><strong>${fmt(d.samples.length,0)}</strong>Located packets</div><div class="coverage-item"><strong>${gaps}</strong>Gaps over 2 minutes</div></div><p class="coverage-message">${esc(message)}</p><p>Details: <strong>${esc(t.detailStatus)}</strong> · Route request: <strong>${esc(t.routeStatus)}</strong> · Invalid coordinates skipped: <strong>${d.invalidPoints}</strong>. ${gaps?'Route lines break across long recording gaps. ':''}GPS speed estimates use coordinate distance / packet interval. Raw speed and signal values are included in the JSON download without assuming their units.</p><p><strong>Start:</strong> ${esc(t.originAddress||t.origin)}<br><strong>Finish:</strong> ${esc(t.destinationAddress||t.destination)}</p>`;
  const fields=Object.entries(d.details).filter(([key,value])=>value==null||typeof value!=='object').filter(([key])=>key!=='tripRouteWithColorCode');
  $('rawFields').innerHTML=fields.map(([key,value])=>`<div class="raw-row"><span>${esc(key)}</span><span>${value==null?'—':esc(value)}</span></div>`).join('');
}
function setTab(name){document.querySelectorAll('[data-tab]').forEach(b=>{const selected=b.dataset.tab===name;b.classList.toggle('active',selected);b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;});for(const tab of ['overview','events','data'])$(tab+'Panel').hidden=tab!==name;}
document.querySelectorAll('[data-tab]').forEach(b=>{b.onclick=()=>setTab(b.dataset.tab);b.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=[...document.querySelectorAll('[data-tab]')];let next=event.key==='Home'?0:event.key==='End'?2:(tabs.indexOf(b)+(event.key==='ArrowRight'?1:2))%3;setTab(tabs[next].dataset.tab);tabs[next].focus();};});setTab('overview');
document.querySelectorAll('[data-range]').forEach(b=>b.onclick=()=>setRange(b.dataset.range));
for(const id of ['fromDate','toDate'])$(id).onchange=()=>{clearPreset();applyFilters();};
$('search').oninput=applyFilters;$('sort').onchange=applyFilters;$('coverageFilter').onchange=applyFilters;
$('resetButton').onclick=()=>{$('search').value='';$('coverageFilter').value='all';$('sort').value='newest';setRange('all');};
$('reloadButton').onclick=()=>window.AtlasData.syncNow();
$('aboutButton').onclick=()=>$('aboutDialog').showModal();$('closeAbout').onclick=()=>$('aboutDialog').close();$('aboutDialog').onclick=event=>{if(event.target===$('aboutDialog')&&event.clientX<$('aboutDialog').getBoundingClientRect().left)$('aboutDialog').close();};
function download(name,body,type){const blob=new Blob([body],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);toast('Download ready: '+name);}
function csvCell(value){let text=String(value??'');if(/^[=+@-]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"';}
$('csvButton').onclick=()=>{const headers=['Trip ID','Date (IST)','Start (IST)','End (IST)','From','To','Distance (km)','Duration (min)','Fuel economy (km/l)','Average speed (km/h)','Top speed (km/h)','Eco score','Route coverage','Export packet status'];const rows=state.filtered.map(t=>[t.id,t.date,time(t.start),time(t.end),t.origin,t.destination,t.distance,t.minutes,t.economy,t.avgSpeed,t.topSpeed,t.eco,coverageName[t.coverage],t.packetStatus]);download('adrenox-trips.csv','\ufeff'+[headers,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n'),'text/csv;charset=utf-8');};
$('jsonButton').onclick=()=>{if(state.detail)download('adrenox-'+state.selected+'.json',JSON.stringify(state.detail,null,2),'application/json');};
$('gpxButton').onclick=()=>{
  const d=state.detail;if(!d?.points.length)return;
  // Exact point times are not supplied; coordinates are exported without invented times.
  // Replay packet times remain available in the JSON export.
  let segments=[],current=[],previous=null;
  for(const p of d.points){const sample=p[2]==null?null:d.samples[p[2]];if(sample&&previous&&sample.t-previous.t>120000){if(current.length)segments.push(current);current=[];}current.push(`<trkpt lat="${p[0]}" lon="${p[1]}"></trkpt>`);previous=sample;}
  if(current.length)segments.push(current);
  const xml=`<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Mahindra Mile Club" xmlns="http://www.topografix.com/GPX/1/1"><metadata><desc>Exported GPS geometry. Per-coordinate timestamps are unavailable and are omitted.</desc></metadata><trk><name>${esc(d.summary.origin)} to ${esc(d.summary.destination)}</name>${segments.map(s=>'<trkseg>'+s.join('')+'</trkseg>').join('')}</trk></gpx>`;
  download('adrenox-'+state.selected+'.gpx',xml,'application/gpx+xml');
};
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
window.addEventListener('atlas:data',async event=>{state.cache.clear();const selected=state.selected;await load(event.detail?.reset);if(!event.detail?.reset&&selected===state.selected&&selected)await selectTrip(selected);});

window.addEventListener('atlas:range',event=>{if(event.detail.target==='filter'){clearPreset();applyFilters();}});
window.addEventListener('atlas:apply-download-range',()=>{for(const [to,from] of [['fromDate','syncFrom'],['toDate','syncTo'],['filterFromTime','syncFromTime'],['filterToTime','syncToTime']])$(to).value=$(from).value;clearPreset();applyFilters();});
