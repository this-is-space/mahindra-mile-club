import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';

export class AppError extends Error {
  constructor(code,message,status=400,retryAfter=0){super(message);this.code=code;this.status=status;this.retryAfter=retryAfter;}
}
export function bounded(value,fallback,min,max){const n=Number(value);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;}
export function config(env=process.env){
  const local=env.ATLAS_LOCAL_DEV==='1'&&!env.VERCEL;
  return {local,demo:local&&env.ATLAS_DEMO==='1',secret:env.SESSION_SECRET,
    redisURL:env.UPSTASH_REDIS_REST_URL||env.KV_REST_API_URL,redisToken:env.UPSTASH_REDIS_REST_TOKEN||env.KV_REST_API_TOKEN,
    parallel:bounded(env.MAX_PARALLEL,6,1,8),globalParallel:bounded(env.GLOBAL_PARALLEL,48,6,200),
    perMinute:bounded(env.ACCOUNT_REQUESTS_PER_MINUTE,240,30,600),
    sessionTTL:bounded(env.SESSION_TTL_SECONDS,7200,300,86400),cacheTTL:bounded(env.CACHE_TTL_SECONDS,600,60,1800),
    origin:env.APP_ORIGIN||(env.VERCEL_URL?'https://'+env.VERCEL_URL:local?'http://127.0.0.1:'+(env.PORT||3000):'')};
}
export function configured(c){return /^[a-f\d]{64}$/i.test(c.secret||'')&&(c.local||(/^https:\/\//.test(c.redisURL||'')&&!!c.redisToken));}
export function assertConfigured(c){if(!configured(c))throw new AppError('SETUP_REQUIRED','This deployment needs its session and Redis environment variables configured.',503);}
export const id=()=>randomBytes(32).toString('base64url');
export const digest=(c,value)=>createHmac('sha256',Buffer.from(c.secret,'hex')).update(String(value)).digest('hex');
export function seal(c,value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(c.secret,'hex'),iv);const data=Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(value)))),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');}
export function unseal(c,value){try{const raw=Buffer.from(value,'base64url'),decipher=createDecipheriv('aes-256-gcm',Buffer.from(c.secret,'hex'),raw.subarray(0,12));decipher.setAuthTag(raw.subarray(12,28));return JSON.parse(gunzipSync(Buffer.concat([decipher.update(raw.subarray(28)),decipher.final()]),{maxOutputLength:16*1024*1024}));}catch{throw new AppError('SESSION_INVALID','Session data is no longer valid. Please sign in again.',401);}}
export function headerValue(value,max=8192){if(typeof value!=='string'||!value||value.length>max||/[^\x20-\xff]|\x7f/.test(value))throw new AppError('INVALID_INPUT','A field contains unsupported characters.');return value;}
export function cookies(req){return Object.fromEntries((req.headers.cookie||'').split(';').map(part=>part.trim().split(/=(.*)/s).slice(0,2)).filter(p=>p.length===2));}
export function setCookie(res,c,name,value,maxAge){const cookie=`${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${c.local?'':'; Secure'}`;const existing=res.getHeader('Set-Cookie')||[];res.setHeader('Set-Cookie',[...(Array.isArray(existing)?existing:[existing]),cookie]);}
export function originGuard(req,c){
  const origin=req.headers.origin;
  // Never derive trust from the user-supplied Host header.
  const allowed=new Set([c.origin]);
  if(c.local)allowed.add('http://localhost:'+(process.env.PORT||3000));
  if(!origin||!allowed.has(origin))throw new AppError('ORIGIN_REJECTED','Open this app at its configured URL and try again.',403);
  if(req.headers['sec-fetch-site']&& !['same-origin','none'].includes(req.headers['sec-fetch-site']))throw new AppError('ORIGIN_REJECTED','Cross-site requests are not accepted.',403);
  if(!String(req.headers['content-type']||'').startsWith('application/json'))throw new AppError('JSON_REQUIRED','Expected a JSON request.',415);
}
export async function body(req){
  if(req.body!==undefined){const raw=typeof req.body==='string'?req.body:JSON.stringify(req.body);if(Buffer.byteLength(raw)>8192)throw new AppError('BODY_TOO_LARGE','Request too large.',413);try{return JSON.parse(raw);}catch{throw new AppError('INVALID_JSON','Invalid JSON.');}}
  const chunks=[];let length=0;for await(const chunk of req){length+=chunk.length;if(length>8192)throw new AppError('BODY_TOO_LARGE','Request too large.',413);chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{throw new AppError('INVALID_JSON','Invalid JSON.');}
}
export function json(res,value,status=200){
  const data=JSON.stringify(value);if(Buffer.byteLength(data)>3_800_000)throw new AppError('PAGE_TOO_LARGE','This data page is unexpectedly large.',502);
  res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','private, no-store, max-age=0');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Vercel-CDN-Cache-Control','no-store');res.end(data);
}
export function failure(res,error){const safe=error instanceof AppError?error:new AppError('SERVICE_ERROR','The service could not complete this request. Please try again.',503);if(safe.retryAfter)res.setHeader('Retry-After',String(safe.retryAfter));json(res,{error:safe.message,code:safe.code,retryAfter:safe.retryAfter},safe.status);}
