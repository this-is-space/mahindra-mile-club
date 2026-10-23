import {readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
async function walk(path){for(const file of await readdir(path,{withFileTypes:true})){const name=path+'/'+file.name;if(file.isDirectory()){if(file.name!=='vendor')await walk(name);}else if(name.endsWith('.js')){const result=spawnSync(process.execPath,['--check',name],{stdio:'inherit'});if(result.status)process.exit(result.status);}}}
for(const dir of ['api','server','shared','public','scripts','test'])await walk(dir);
console.log('JavaScript syntax checks passed.');
