import {spawnSync} from 'node:child_process';
import {mkdir,rm} from 'node:fs/promises';
await mkdir('artifacts',{recursive:true});const destination='artifacts/adrenox-atlas-vercel.zip';
await rm(destination,{force:true});
// Explicit allowlist: no sessions, local .env files, exports, or browser artifacts.
const result=spawnSync('zip',['-qr',destination,'.github','api','server','shared','public','scripts','test','package.json','package-lock.json','vercel.json','.env.example','.gitignore','.vercelignore','README.md'],{stdio:'inherit'});
if(result.status)process.exit(result.status);console.log(destination);
