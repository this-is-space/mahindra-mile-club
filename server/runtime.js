import {config,failure} from './core.js';
import {RedisStore} from './store.js';
import {Upstream} from './upstream.js';
import {createService} from './service.js';
let localStorePromise;
export async function handle(name,req,res){
  try{
    const c=config();
    const store=c.local?await (localStorePromise??=import('./local-store.js').then(async({LocalStore})=>{const store=new LocalStore(c,new URL(c.demo?'../.local/demo-leaderboard.enc':'../.local/leaderboard.enc',import.meta.url));await store.ready;return store;})):new RedisStore(c);
    const upstream=c.demo?new (await import('./demo.js')).DemoUpstream({multipleVehicles:true}):new Upstream();
    return await createService(c,store,upstream)[name](req,res);
  }catch(error){if(!res.writableEnded)failure(res,error);}
}
