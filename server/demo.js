// Synthetic development fixtures. Never enabled on Vercel.
const reply=data=>({status:200,data,headers:new Headers(),retryAfter:1});
function trip(date){const [year,month,day]=date.split('-'),id=day+month+year.slice(2)+'01',start=Date.parse(date+'T03:30:00Z');return {tripId:id,startTime:start,endTime:start+1800000,startingPlace:'Marine Drive',destinationPlace:'Worli Seaface',distanceCovered:12.4,tripDuration:'00:30',fuelEconomy:14.6,avgSpeed:25,topSpeed:54,ecoScore:82,pktStatus:2,alertSummaries:[]};}
export class DemoUpstream{
  constructor({multipleVehicles=false}={}){this.multipleVehicles=multipleVehicles;}
  async request(operation,{body,headers={}}={}){
    await new Promise(resolve=>setTimeout(resolve,60));
    if(operation==='login')return {...reply({Code:'AE1500'}),headers:new Headers({'x-amzn-remapped-authorization':'demo-challenge'})};
    if(operation==='sendOTP')return reply({status:'success'});
    if(operation==='otp')return headers.OTP==='123456'?{...reply({Code:'200'}),headers:new Headers({jwttoken:'demo-token',refreshtoken:'demo-refresh'})}:{...reply({message:'Invalid OTP'}),status:401};
    if(operation==='vehicles')return reply({status:'success',data:{vehicleList:[{vin:'synthetic-vehicle-only',vehicleName:'Demo XUV700',registrationNumber:'SYNTHETIC DATA'},...(this.multipleVehicles?[{vin:'synthetic-vehicle-two',vehicleName:'Demo Scorpio-N',variantName:'Z8 Diesel',registrationNumber:'DEMO02TEST'}]:[])]}});
    if(operation==='day'){const date=body.startDate.split('/').reverse().join('-');const row=trip(date);if(body.vehicleId==='synthetic-vehicle-two')row.distanceCovered=24.8;return reply({statusCode:200,dataModel:[row]});}
    const id=body.tripId,date='20'+id.slice(4,6)+'-'+id.slice(2,4)+'-'+id.slice(0,2),t=trip(date);
    if(operation==='detail')return reply({statusCode:200,dataModel:t});
    if(operation==='route')return reply({statusCode:200,dataModel:{tripRouteCoordinates:Array.from({length:61},(_,i)=>({timeStamp:t.startTime+i*30000,geoLocation:{latitude:[18.944+i*.00105],longitude:[72.823+i*.00013+Math.sin(i/8)*.0005],altitude:12},signalData:[]})),stopOverCoordinates:[]}});
    throw Error('Unknown demo operation');
  }
}
