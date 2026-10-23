import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {handle} from '../server/runtime.js';
const root=fileURLToPath(new URL('../',import.meta.url)),demo=process.argv.includes('--demo');
process.env.ATLAS_LOCAL_DEV='1';if(demo)process.env.ATLAS_DEMO='1';
if(!process.env.SESSION_SECRET){
  await mkdir(root+'.local',{recursive:true,mode:0o700});
  const path=root+'.local/'+(demo?'demo-secret':'session-secret');
  try{process.env.SESSION_SECRET=(await readFile(path,'utf8')).trim();}catch(error){if(error.code!=='ENOENT')throw error;process.env.SESSION_SECRET=randomBytes(32).toString('hex');await writeFile(path,process.env.SESSION_SECRET,{mode:0o600,flag:'wx'});}
}
const port=Number(process.env.PORT||3000),types={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',geojson:'application/geo+json',svg:'image/svg+xml'};
const deployment=JSON.parse(await readFile(root+'vercel.json','utf8'));
const server=createServer(async(req,res)=>{
  try{for(const rule of deployment.headers||[])if(rule.source==='/(.*)')for(const header of rule.headers)res.setHeader(header.key,header.value);
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(/^\/api\/(auth|vehicles|trips|leaderboard)$/.test(pathname))return await handle(pathname.split('/')[2],req,res);
    if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);return res.end();}
    const path=decodeURIComponent(pathname==='/'?'/index.html':pathname);
    if(path.includes('..')||path.includes('\\')||path.includes('\0')){res.writeHead(400);return res.end();}
    const file=path.startsWith('/shared/')?root+path.slice(1):root+'public'+path;
    const content=await readFile(file);res.setHeader('Content-Type',(types[path.split('.').pop()]||'application/octet-stream')+'; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(req.method==='HEAD'?undefined:content);
  }catch{if(!res.writableEnded){res.writeHead(404);res.end('Not found');}}
});
server.listen(port,'127.0.0.1',()=>console.log(`Mahindra Mile Club ${demo?'DEMO':'local'}: http://127.0.0.1:${port}`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
