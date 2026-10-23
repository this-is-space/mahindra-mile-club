/** Dynamic, bounded queue. All attempts share one budget, including retries. */
export class DownloadPool {
  constructor({concurrency=6,onProgress=()=>{},maxAttempts=4,random=Math.random,now=Date.now}={}){
    this.maximum=concurrency;this.concurrency=concurrency;this.onProgress=onProgress;this.maxAttempts=maxAttempts;this.random=random;this.now=now;
    this.jobs=[];this.keys=new Set();this.active=0;this.total=0;this.done=0;this.failures=new Map();this.paused=false;this.stopped=false;this.cooldownUntil=0;this.successes=0;this.controller=new AbortController();this.waiters=[];
  }
  add(key,run,priority=false){if(this.keys.has(key))return;this.keys.add(key);this.total++;const job={key,run,attempt:0,readyAt:0};priority?this.jobs.unshift(job):this.jobs.push(job);this.pump();}
  promote(key){const i=this.jobs.findIndex(j=>j.key===key);if(i>=0)this.jobs.unshift(this.jobs.splice(i,1)[0]);this.pump();}
  snapshot(){return {active:this.active,queued:this.jobs.length,total:this.total,done:this.done,failed:this.failures.size,parallel:this.concurrency,paused:this.paused,cooldown:Math.max(0,Math.ceil((this.cooldownUntil-this.now())/1000))};}
  pause(){this.paused=true;this.notify();}
  resume(){this.paused=false;this.pump();}
  cancel(){this.stopped=true;clearTimeout(this.timer);this.controller.abort();this.jobs=[];this.notify();}
  retryFailed(){for(const [key,job] of this.failures){job.attempt=0;job.readyAt=0;this.jobs.push(job);}this.failures.clear();this.paused=false;this.pump();}
  idle(){if(!this.active&&!this.jobs.length)return Promise.resolve();return new Promise(resolve=>this.waiters.push(resolve));}
  notify(){this.onProgress(this.snapshot());if(!this.active&&!this.jobs.length){clearTimeout(this.timer);for(const resolve of this.waiters.splice(0))resolve();}}
  pump(){
    clearTimeout(this.timer);if(this.stopped||this.paused){this.notify();return;}
    const now=this.now();if(this.cooldownUntil>now){this.notify();this.timer=setTimeout(()=>this.pump(),Math.min(1000,this.cooldownUntil-now));return;}
    while(this.active<this.concurrency){const i=this.jobs.findIndex(j=>j.readyAt<=now);if(i<0)break;this.launch(this.jobs.splice(i,1)[0]);}
    if(this.jobs.length&&this.active<this.concurrency){const delay=Math.max(10,Math.min(...this.jobs.map(j=>j.readyAt))-this.now());this.timer=setTimeout(()=>this.pump(),delay);}
    this.notify();
  }
  async launch(job){this.active++;job.attempt++;
    try{await job.run(this.controller.signal);if(!this.stopped){this.done++;this.successes++;if(this.successes>=12&&this.concurrency<this.maximum){this.concurrency++;this.successes=0;}}}
    catch(error){if(!this.stopped){
      if(error.status===401){this.failures.set(job.key,{...job,error});this.paused=true;this.authExpired=true;}
      else if((error.status===429||error.status>=500||error.name==='TypeError')&&job.attempt<this.maxAttempts){
        const retryAfter=Math.max(0,Number(error.retryAfter)||0),delay=Math.max(retryAfter*1000,Math.min(30000,500*2**job.attempt))*(1+this.random()*.2);
        job.readyAt=this.now()+delay;this.jobs.push(job);
        if(error.status===429){this.concurrency=Math.max(1,Math.floor(this.concurrency/2));this.successes=0;this.cooldownUntil=Math.max(this.cooldownUntil,job.readyAt);}
      }else this.failures.set(job.key,{...job,error});
    }}finally{this.active--;this.pump();}
  }
}
