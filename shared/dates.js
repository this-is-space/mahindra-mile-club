export const IST_OFFSET=19800000;
export const istDate=(now=Date.now())=>new Date(now+IST_OFFSET).toISOString().slice(0,10);
export function shiftMonth(date,months){const [y,m,d]=date.split('-').map(Number),first=new Date(Date.UTC(y,m-1+months,1)),last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();return new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth(),Math.min(d,last))).toISOString().slice(0,10);}
export function calendarWindow(now=Date.now()){const today=istDate(now),month=today.slice(0,7),start=month+'-01',end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);return {today,min:shiftMonth(today,-3),month,start,end,daysExpected:Number(today.slice(8)),timezone:'Asia/Kolkata'};}
export function validDate(date){return typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;}
export function inDownloadWindow(date,now=Date.now()){const w=calendarWindow(now);return validDate(date)&&date>=w.min&&date<=w.today;}
export function tripDate(id){if(!/^\d{8}$/.test(id||''))return '';const date=`20${id.slice(4,6)}-${id.slice(2,4)}-${id.slice(0,2)}`;return validDate(date)?date:'';}
export function dateList(from,to){const dates=[];for(let n=Date.parse(from+'T00:00:00Z');n<=Date.parse(to+'T00:00:00Z');n+=86400000)dates.push(new Date(n).toISOString().slice(0,10));return dates;}
export function rangeContains(start,date,from,to,fromTime='00:00',toTime='23:59'){if(!from||!to)return true;const lower=Date.parse(`${from}T${fromTime}:00+05:30`),upper=Date.parse(`${to}T${toTime}:59.999+05:30`);return start==null?date>=from&&date<=to&&fromTime==='00:00'&&toTime==='23:59':start>=lower&&start<=upper;}
