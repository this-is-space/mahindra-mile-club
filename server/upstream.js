import {AppError,headerValue} from './core.js';

export const BASE='https://interface.mahindramobilitysolution.com/V1/';
export const PATHS={login:'auth/login',sendOTP:'requestaccess/generateOtpAppIdMapping',otp:'auth/validate/otp',vehicles:'vehicleservice/myInfo',day:'iTraMS-webservices/webapi/tripsummary/search',detail:'iTraMS-webservices/webapi/tripsummary/byTripAndVehicleId',route:'iTraMS-webservices/webapi/tripsummary/tripRoute'};
export class Upstream {
  constructor(fetcher=fetch){this.fetcher=fetcher;}
  async request(operation,{authorization,headers={},body}={}){
    const path=PATHS[operation];if(!path)throw new AppError('INVALID_OPERATION','Unsupported request.');
    const cleanHeaders={'Content-Type':'application/json',Accept:'application/json',...headers};
    if(authorization)cleanHeaders.Authorization=authorization;
    for(const value of Object.values(cleanHeaders))headerValue(value);
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),18000);
    try{
      const response=await this.fetcher(BASE+path,{method:operation==='otp'||body!==undefined?'POST':'GET',headers:cleanHeaders,body:body!==undefined?JSON.stringify(body):operation==='otp'?'':undefined,redirect:'manual',signal:controller.signal});
      if(response.status>=300&&response.status<400)throw new AppError('REDIRECT_REJECTED','Adrenox redirected the request; credentials were not forwarded.',502);
      const chunks=[];let length=0;const reader=response.body?.getReader();
      if(reader)while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>32*1024*1024){controller.abort();throw new AppError('UPSTREAM_TOO_LARGE','Adrenox returned an unexpectedly large response for one request.',502);}chunks.push(Buffer.from(value));}
      let data={};try{data=JSON.parse(Buffer.concat(chunks).toString());}catch{
        // Login/OTP success is carried in response headers, and may have an
        // empty or non-JSON body. Match the Python client's header-based flow,
        // but keep data endpoints strict and require both success credentials.
        const headerAuthenticated=['login','otp'].includes(operation)&&response.status===200&&authTokens({headers:response.headers});
        if(response.ok&&!headerAuthenticated)throw new AppError('BAD_RESPONSE','Adrenox returned an unreadable response.',502);
      }
      const retryHeader=response.headers.get('retry-after');let retryAfter=Number(retryHeader);if(!Number.isFinite(retryAfter))retryAfter=Math.ceil((Date.parse(retryHeader)-Date.now())/1000);
      return {status:response.status,headers:response.headers,data,retryAfter:Number.isFinite(retryAfter)&&retryAfter>0?Math.min(retryAfter,3600):30};
    }catch(error){if(error instanceof AppError)throw error;throw new AppError(controller.signal.aborted?'UPSTREAM_TIMEOUT':'UPSTREAM_NETWORK','Adrenox could not be reached. Please try again.',503);}finally{clearTimeout(timer);}
  }
}
// The MFA response model uses lowercase `code`; login uses `Code`.
// Only short protocol error codes are safe to include in diagnostics.
export function authCode(reply){return String(reply.data?.Code??reply.data?.code??'');}
function otpFailureMessage(value,secrets){
  if(typeof value!=='string')return '';
  let text=value;
  for(const secret of secrets)if(secret)text=text.split(secret).join('[redacted]');
  return text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[redacted]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi,'[redacted]')
    .replace(/\beyJ[\w.-]+/g,'[redacted]')
    .replace(/[a-z\d_+/=-]{20,}/gi,'[redacted]')
    .replace(/\b(?:\d[\s()-]*){4,}\b/g,'[redacted]')
    .replace(/[<>\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,240);
}
export function authFailure(reply,stage='Login',secrets=[]){
  const rawCode=authCode(reply),text=rawCode+' '+String(reply.data?.message||''),code=text.match(/\bAE\d{4,6}\b/i)?.[0]?.toUpperCase();
  // Observed live: HTTP 200 with an unsuccessful MFA body, no numeric code.
  // Adrenox does not disclose its reset time, so do not invent a retry countdown.
  if(stage==='Send OTP'&&/OTP generation has reached maximum limit for the day/i.test(String(reply.data?.message||'')))throw new AppError('OTP_DAILY_LIMIT','Adrenox has reached its daily OTP limit. Please try again the next day. Adrenox did not provide an exact reset time.',429);
  if(reply.status===429||Number(rawCode)===429||Number(reply.data?.statusCode)===429)throw new AppError('UPSTREAM_RATE_LIMIT','Adrenox has rate-limited this request. Please wait.',429,reply.retryAfter||60);
  const messages={AE1013:'Your Adrenox account is locked.',AE1014:'Your Adrenox account is deactivated.',AE10131:'Check your mobile number and password.',AE10132:'Check your mobile number and password.',AE1054:'This vehicle has been delinked.',AE1016:'Another Adrenox session is active. To replace it, enable the session-replacement option and sign in again.'};
  if(code==='AE1016')throw new AppError('SESSION_CONFLICT',messages[code],409);
  if(stage==='Send OTP'){
    const upstreamCode=/^(?:[A-Z]{1,8}[-_]?)?\d{2,6}$/i.test(rawCode)?rawCode.toUpperCase():code;
    const reference=`Adrenox HTTP ${reply.status}${upstreamCode?', code '+upstreamCode:''}`;
    const reason=otpFailureMessage(reply.data?.message,secrets);
    const status=reply.status>=500?502:[401,403].includes(reply.status)?reply.status:502;
    const fallback=[401,403].includes(reply.status)?'Adrenox rejected the device-verification session. Start a new sign-in.':'Adrenox did not confirm sending the OTP. Please try again later.';
    throw new AppError(code||'OTP_SEND_REJECTED',`${messages[code]||fallback}${reason?' Adrenox says: '+reason:''} (${reference})`,status);
  }
  throw new AppError(code||'AUTH_REJECTED',messages[code]||`${stage} was not accepted by Adrenox. Check your details and try again.`,reply.status>=500?502:401);
}
export function authTokens(reply){const auth=reply.headers.get('jwttoken'),refresh=reply.headers.get('refreshtoken');return auth&&refresh?headerValue(auth):null;}
export function dataPayload(reply,key,type='object'){
  if(reply.status===429||reply.data?.statusCode===429)throw new AppError('UPSTREAM_RATE_LIMIT','Adrenox asked us to slow down. Downloads will resume after a cooldown.',429,reply.retryAfter||30);
  if([401,403].includes(reply.status)||[401,403].includes(reply.data?.statusCode))throw new AppError('SESSION_EXPIRED','Your Adrenox session expired. Sign in again to resume.',401);
  if(reply.status!==200)throw new AppError('UPSTREAM_ERROR',`Adrenox returned HTTP ${reply.status}. This request can be retried.`,502);
  const data=reply.data;
  if(!data||typeof data!=='object'||(data.statusCode!=null&&data.statusCode!==200)||data.responseMessage?.some?.(m=>String(m.type).toUpperCase()==='ERROR'))throw new AppError('UPSTREAM_ERROR','Adrenox reported an unsuccessful response.',502);
  const value=data[key];if(!value||typeof value!=='object'||(type==='array'?!Array.isArray(value):Array.isArray(value)))throw new AppError('BAD_RESPONSE','Adrenox returned an unexpected data format.',502);
  return value;
}
export function sanitize(value){
  const hidden=new Set(['_id','vin','vinplaintext','din','vehicleid','customerid','modelid','variantid','alertid','authorization','jwttoken','refreshtoken','refresh_token','password','otp']);
  if(Array.isArray(value))return value.map(sanitize);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!hidden.has(key.toLowerCase())).map(([key,item])=>[key,sanitize(item)]));
  return value;
}
export function dateInput(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new AppError('INVALID_DATE','Use a valid calendar date.');const date=new Date(value+'T00:00:00Z');if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==value||value<'2010-01-01'||+date>Date.now()+86400000)throw new AppError('INVALID_DATE','Date is outside the supported range.');return value;}
export function tripInput(value){if(typeof value!=='string'||!/^\d{8}$/.test(value))throw new AppError('INVALID_TRIP','Invalid trip ID.');return value;}

// Responses stay comfortably below Vercel's 4.5 MB limit. Full routes are paged,
// not truncated. Temporary encrypted pages are shared only within one account.
export function makePages(kind,value,limit=350_000){
  const items=kind==='day'?value:kind==='route'?[...(value.tripRouteCoordinates||[]).map(v=>({packet:v})),...(value.stopOverCoordinates||[]).map(v=>({stop:v}))]:null;
  if(!items){const encoded=JSON.stringify(value);if(Buffer.byteLength(encoded)>3_000_000)throw new AppError('DETAIL_TOO_LARGE','The trip-detail document is unusually large.',502);return [{data:value,page:0,pages:1}];}
  const groups=[];let group=[],size=0;
  for(const item of items){const n=Buffer.byteLength(JSON.stringify(item));if(n>limit)throw new AppError('RECORD_TOO_LARGE','One Adrenox record is too large to page safely.',502);if(size+n>limit&&group.length){groups.push(group);group=[];size=0;}group.push(item);size+=n;}
  groups.push(group);
  return groups.map((group,page)=>({page,pages:groups.length,data:kind==='day'?group:{tripRouteCoordinates:group.filter(x=>x.packet).map(x=>x.packet),stopOverCoordinates:group.filter(x=>x.stop).map(x=>x.stop)}}));
}
