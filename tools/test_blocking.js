// 固定种子的随机射击测试：每种天气 1000 发。
const fs=require('fs'),vm=require('vm'),path=require('path');
const root=path.resolve(__dirname,'..');
function load(sourceWaves){
 const c={console,performance,location:{protocol:'file:'}};
 c.window=c;vm.createContext(c);
 for(const f of ['js/config.js','data/balance.js','js/balance.js','js/waves.js']){
   let s=fs.readFileSync(path.join(root,f),'utf8');
   if(f==='js/waves.js'&&sourceWaves)s=sourceWaves;
   vm.runInContext(s,c);
 }
 return c.PV;
}
function measure(PV,opts={}){
 let seed=1;
 const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
 const out={};
 for(const id of ['sunny','rain','storm']){
   const w={...PV.WEATHERS[id],windAngle:opts.old?Math.PI*.22:53*Math.PI/180};
   let blocked=0,contacts=0;
   const N=1000;
   const C=PV.CANNON;
   for(let n=0;n<N;n++){
     let x=300+rnd()*2600,y=300+rnd()*2600,z=C.muzzleHeight,vz=PV.SHIP_TYPES.player.cannonVz;
     const a=rnd()*Math.PI*2,sp=PV.SHIP_TYPES.player.cannonSpeed;
     const vx=Math.cos(a)*sp,vy=Math.sin(a)*sp;
     let t=rnd()*20,dist=0;
     for(let k=0;k<240;k++){
       const dt=1/60;x+=vx*dt;y+=vy*dt;vz-=PV.GRAVITY*dt;z+=vz*dt;t+=dt;dist+=sp*dt;
       if(dist>C.safeDist){
         const h=opts.original?PV.Waves.getHeight(x,y,t,w):PV.Waves.getBlockHeight(x,y,t,w);
         if(z-C.radius<=h+C.blockMargin){
           contacts++;
           const crest=opts.original?h>=w.crestThreshold:PV.Waves.isBlockingCrest(h,w);
           if(crest)blocked++;
           break;
         }
       }
     }
   }
   for(let n=0;n<5000;n++){rnd();rnd();rnd();}
   out[id]=+(blocked/N*100).toFixed(1);
 }
 return out;
}
module.exports={load,measure};
if(require.main===module){
 const PV=load();
 console.log(JSON.stringify(measure(PV)));
}
