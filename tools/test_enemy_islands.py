import os, threading, json, sys, time
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from playwright.sync_api import sync_playwright

GAME=sys.argv[1] if len(sys.argv)>1 else "/workspace/pirate-voxel/game"
OUT=sys.argv[2] if len(sys.argv)>2 else "/workspace/pirate-voxel/island_test.json"
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*a): pass
httpd=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=GAME))
threading.Thread(target=httpd.serve_forever,daemon=True).start()
errors=[]
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,executable_path="/usr/bin/google-chrome",args=["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--no-sandbox"])
 page=b.new_page(viewport={"width":960,"height":720})
 page.on("console",lambda m:errors.append(m.text) if m.type=="error" else None)
 page.on("pageerror",lambda e:errors.append(str(e)))
 page.goto(f"http://127.0.0.1:{httpd.server_address[1]}/",wait_until="networkidle")
 page.wait_for_function("()=>Boolean(window.__R5__)")
 page.click("#btn-start");page.click("#tutorial-skip")
 result=page.evaluate("""async()=>{
 const a=__R5__;
 a.setPaused(true);a.applyPreset('play');a.resetMatch(3);await a.waitReady();
 const {hullCapsule}=await import('./src/hullCollision.js');
 const player=a.playerShip;
 const find=id=>a.battle.enemies.find(e=>e.cfg.id===id);
 const ships={sloop:find('sloop'),brig:find('brig'),warship:find('warship')};
 const original=a.battle.enemies.slice();
 const fire=a.combat.fireBroadside;
 a.combat.fireBroadside=()=>false;
 const impact=a.combat.spawnHitExplosion;
 a.combat.spawnHitExplosion=()=>{};
 const obstacles=a.islands.obstacles;
 const dt=1/30;
 const clear=(x,z,margin=8)=>Math.abs(x)<138&&Math.abs(z)<138&&obstacles.every(o=>Math.hypot(x-o.x,z-o.z)>o.radius+margin);
 function place(s,x,z,h){
   s.x=x;s.z=z;s.heading=h;s.vx=s.vz=s.speed=0;s.rudder=0;
   s.collisionCount=0;s.sinking=false;s.dead=false;s.isDragged=false;s.hp=s.maxHp;
   s.group.visible=true;s.resetVisuals();
   delete s.aiNavigation;
   if(s.wake)s.wake.clear();
 }
 const cases=[];
 for(const oi of [0,1,2,3,10,11]){
  const obs=obstacles[oi];
  for(let side=0;side<4;side++){
   const type=['sloop','brig','warship'][(oi+side)%3];
   const e=ships[type];
   let angle=side*Math.PI/2+0.13*(oi%3);
   const hull=hullCapsule(e);
   const extent=Math.max(...[[hull.x1,hull.z1],[hull.x2,hull.z2]].map(([x,z])=>Math.hypot(x-e.x,z-e.z)))+hull.r;
   let ux=Math.cos(angle),uz=Math.sin(angle);
   const mode=(side+oi)%2;
   const startDist=obs.radius+(mode===0?extent+0.25:extent+14);
   if(!clear(obs.x+ux*startDist,obs.z+uz*startDist,0.1)||!clear(obs.x-ux*32,obs.z-uz*32)){
     continue;
   }
   for(const s of original)s.group.visible=false;
   a.battle.enemies.length=0;a.battle.enemies.push(e);
   const sx=obs.x+ux*startDist,sz=obs.z+uz*startDist;
   place(player,obs.x-ux*34,obs.z-uz*34,0);
   place(e,sx,sz,Math.atan2(ux,uz));
   const setup={start:[sx,sz],player:[player.x,player.z]};
   let stuck=0,totalStuck=0,windowT=0,wx=e.x,wz=e.z,crossed=false,crossTime=null,maxPenetration=0;
   const trace=[];
   for(let i=0;i<60*30;i++){
    player.x=setup.player[0];player.z=setup.player[1];player.vx=player.vz=0;
    e.hp=e.maxHp;player.hp=player.maxHp;
    a.battle.update(dt,3+i*dt,player,obstacles,a.currentWeather);
    windowT+=dt;
    if(windowT>=1.5-1e-8){
      const moved=Math.hypot(e.x-wx,e.z-wz);
      if(moved<1.5 && !e.isDragged){stuck++;totalStuck+=windowT;}
      windowT=0;wx=e.x;wz=e.z;
    }
    if(!crossed && Math.hypot(e.x-player.x,e.z-player.z)<22){crossed=true;crossTime=+(i*dt).toFixed(2);}
    if(i%300===0)trace.push([+(i*dt).toFixed(0),+e.x.toFixed(1),+e.z.toFixed(1)]);
    if(i%15===0){
      const h=hullCapsule(e);
      for(const o of obstacles.flatMap(o=>o.circles||[o])){
       const dx=h.x2-h.x1,dz=h.z2-h.z1,l=dx*dx+dz*dz;
       const q=l?Math.max(0,Math.min(1,((o.x-h.x1)*dx+(o.z-h.z1)*dz)/l)):0;
       const pen=o.radius+h.r-Math.hypot(h.x1+dx*q-o.x,h.z1+dz*q-o.z);
       maxPenetration=Math.max(maxPenetration,pen);
      }
    }
   }
   cases.push({island:obs.name,type,side,mode:mode===0?'contact':'approach',stuck,
     stuckSeconds:+totalStuck.toFixed(1),collisions:e.collisionCount,crossed,crossTime,
     recoveries:e.aiNavigation?.recoveries??0,maxPenetration:+maxPenetration.toFixed(3),trace});
  }
 }
 // Harpoon state: hold an enemy motionless against an island while marked as dragged.
 const e=ships.warship||original[0],obs=obstacles[0];
 a.battle.enemies.length=0;a.battle.enemies.push(e);
 const h=hullCapsule(e);
 const extent=Math.max(...[[h.x1,h.z1],[h.x2,h.z2]].map(([x,z])=>Math.hypot(x-e.x,z-e.z)))+h.r;
 const x=obs.x+obs.radius+extent+0.1,z=obs.z;
 place(e,x,z,Math.PI/2);place(player,obs.x-34,obs.z,0);
 e.isDragged=true;
 let draggedStuck=0,dragRecoveries=0;
 for(let window=0;window<4;window++){
  for(let i=0;i<45;i++){
   e.x=x;e.z=z;e.vx=e.vz=0;e.heading=Math.PI/2;e.isDragged=true;
   a.battle.update(dt,3+(window*45+i)*dt,player,obstacles,a.currentWeather);
  }
  dragRecoveries=e.aiNavigation?.recoveries??0;
  if(e.aiNavigation?.recovery)draggedStuck++;
 }
 e.isDragged=false;
 for(let i=0;i<90;i++){
   e.x=x;e.z=z;e.vx=e.vz=0;e.heading=Math.PI/2;
   a.battle.update(dt,10+i*dt,player,obstacles,a.currentWeather);
 }
 const afterRelease=e.aiNavigation?.recoveries??0;
 a.combat.fireBroadside=fire;a.combat.spawnHitExplosion=impact;
 a.battle.enemies.length=0;a.battle.enemies.push(...original);
 return {cases,totalCases:cases.length,stuck:cases.reduce((n,c)=>n+c.stuck,0),
  stuckCases:cases.filter(c=>c.stuck>0).length,crossed:cases.filter(c=>c.crossed).length,
  collisions:cases.reduce((n,c)=>n+c.collisions,0),
  recoveries:cases.reduce((n,c)=>n+c.recoveries,0),
  harpoon:{dragRecoveries,draggedStuck,afterRelease}};
 }""")
 result['errors']=errors
 with open(OUT,"w") as f:json.dump(result,f,ensure_ascii=False,indent=2)
 print(json.dumps({k:v for k,v in result.items() if k!='cases'},ensure_ascii=False))
 for c in result['cases']:print(c['island'],c['type'],c['side'],c['mode'],'stuck',c['stuck'],'hit',c['collisions'],'cross',c['crossTime'],'recover',c['recoveries'])
 b.close()
httpd.shutdown()
assert not errors
