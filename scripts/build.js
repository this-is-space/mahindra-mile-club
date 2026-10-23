import {cp,mkdir,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
await rm(root+'dist',{recursive:true,force:true});await mkdir(root+'dist',{recursive:true});
await cp(root+'public',root+'dist',{recursive:true});await cp(root+'shared',root+'dist/shared',{recursive:true});
console.log('Built dist: static UI and shared browser modules. Server functions remain in api/.');
