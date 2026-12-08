const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const express=require('express');
const sharp=require('sharp');
const {Store,TOGETHER_SHOT_LIMIT}=require('../../../shared/store');
const {createWiss}=require('../../../shared/router');
(async()=>{
 assert.equal(TOGETHER_SHOT_LIMIT,3);
 // Store: the third shot closes the session and queues all three photos for the album.
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'together-limit-'));
 const httpRoot=fs.mkdtempSync(path.join(os.tmpdir(),'together-limit-http-'));
 let wiss,server;
 try {
  const store=new Store(root,6),host=store.createSession(),sid=host.sessionId;
  const photographer=store.join(store.data.sessions[sid].joinCode,'photographer');
  const shoot=key=>store.capture(sid,photographer.token,{captureId:key,expectedVersion:store.data.sessions[sid].version},`${key}.jpg`);
  shoot('shot-0001');shoot('shot-0002');
  assert.equal(store.data.sessions[sid].closed,undefined,'two shots keep the session open');
  assert.equal(Object.keys(store.data.jobs).length,0);
  shoot('shot-0003');
  const s=store.data.sessions[sid];
  assert.equal(s.closed,true);assert.equal(s.closedReason,'shot-limit');
  const photos=Object.values(store.data.photos).filter(p=>p.sessionId===sid);
  assert.equal(photos.length,3);
  for(const p of photos){assert.equal(p.decision,'saved');assert.equal(p.shareStatus,'queued');assert.ok(store.data.jobs[`immich:${p.id}`]);}
  assert.throws(()=>shoot('shot-0004'),e=>e.statusCode===409);
  assert.throws(()=>store.join(s.joinCode),e=>e.statusCode===409);
  // Pair-sized stores are unaffected by the Together limit.
  const pair=new Store(path.join(root,'pair'),1),ph=pair.createSession(),pid=ph.sessionId;
  pair.transaction(d=>{d.sessions[pid].photographerTokenHash=require('../../../shared/store').hash('pair-photographer');});
  for(const k of ['pair-0001','pair-0002','pair-0003','pair-0004']) assert.equal(pair.capture(pid,'pair-photographer',{captureId:k,expectedVersion:pair.data.sessions[pid].version},`${k}.jpg`).decision,'draft');
  assert.equal(pair.data.sessions[pid].closed,undefined);

  // HTTP: every participant sees the shot count and the closed state after the third upload.
  wiss=createWiss({root:httpRoot,noWorker:true,env:{}});
  const app=express();app.use('/api/wiss',wiss.router);
  server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base=`http://127.0.0.1:${server.address().port}/api/wiss`;
  const h=wiss.store.createSession();
  const code=wiss.store.data.sessions[h.sessionId].joinCode;
  const post=(p,body,token)=>fetch(base+p,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
  const cam=await (await post('/join',{joinCode:code,role:'photographer'})).json();
  const guest=await (await post('/join',{joinCode:code,role:'subject'})).json();
  const get=token=>fetch(`${base}/sessions/${h.sessionId}`,{headers:{Authorization:`Bearer ${token}`}}).then(r=>r.json());
  const jpeg=await sharp({create:{width:400,height:300,channels:3,background:'white'}}).jpeg().toBuffer();
  const upload=async captureId=>{const st=await get(cam.token);const f=new FormData();f.set('captureId',captureId);f.set('expectedVersion',String(st.version));f.set('photo',new Blob([jpeg],{type:'image/jpeg'}),'c.jpg');return fetch(`${base}/sessions/${h.sessionId}/photos`,{method:'POST',headers:{Authorization:`Bearer ${cam.token}`},body:f});};
  let st=await get(h.token);assert.equal(st.shotLimit,3);assert.equal(st.shotCount,0);
  for(const id of ['http-0001','http-0002']) assert.equal((await upload(id)).status,201);
  st=await get(guest.token);assert.equal(st.shotCount,2);assert.equal(st.closed,false);
  assert.equal((await upload('http-0003')).status,201);
  for(const t of [h.token,guest.token,cam.token]){st=await get(t);assert.equal(st.closed,true);assert.equal(st.shotCount,3);}
  assert.equal((await upload('http-0004')).status,409,'no fourth shot');
  assert.equal(Object.values(wiss.store.data.jobs).filter(j=>j.sessionId===h.sessionId).length,3,'all three shots queued for the album');
  console.log('Shot limit passed: third shot ends the session, all three photos queue for the album, fourth shot rejected, Pair unaffected');
 } finally {wiss?.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});fs.rmSync(httpRoot,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
