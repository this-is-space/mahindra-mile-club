import {normalizeTrip} from './shared/normalize.js';
self.onmessage=event=>{const {id,record,model}=event.data;try{self.postMessage({id,result:normalizeTrip(record,model)});}catch{self.postMessage({id,error:'Trip data could not be normalized.'});}};
