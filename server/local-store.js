import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {MemoryStore} from './store.js';
import {seal,unseal} from './core.js';
// Local testing retains only leaderboard records. Auth sessions remain in memory.
export class LocalStore extends MemoryStore{
  constructor(c,path){super(c);this.path=path;this.writes=Promise.resolve();this.ready=this.restore();}
  async restore(){try{const state=unseal(this.c,await readFile(this.path,'utf8'));this.boards=state.boards||{};for(const [key,value] of state.profiles||[])this.values.set(key,value);}catch(error){if(error.code!=='ENOENT')throw error;}}
  async persist(){for(const [month,rows] of Object.entries(this.boards)){for(const [id,row] of Object.entries(rows))if(row.expires<=Date.now())delete rows[id];if(!Object.keys(rows).length)delete this.boards[month];}const state={boards:this.boards,profiles:[...this.values].filter(([k,v])=>k.startsWith('leader-profile:')&&v.expires>Date.now())},encoded=seal(this.c,state);this.writes=this.writes.catch(()=>{}).then(async()=>{await mkdir(new URL('./',this.path),{recursive:true,mode:0o700});const temporary=new URL(this.path.href+'.tmp');await writeFile(temporary,encoded,{mode:0o600});await rename(temporary,this.path);});return this.writes;}
  async get(key){await this.ready;return super.get(key);}
  async set(key,value,ttl){await this.ready;const result=await super.set(key,value,ttl);if(key.startsWith('leader-profile:'))await this.persist();return result;}
  async boardUpdate(...args){await this.ready;await super.boardUpdate(...args);await this.persist();}
  async boardRead(...args){await this.ready;return super.boardRead(...args);}
}
