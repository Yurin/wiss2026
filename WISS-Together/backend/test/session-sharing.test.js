const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../../../shared/store');
const {VERSION}=require('../../../shared/session-sharing');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'together-sharing-'));
try {
 let store=new Store(root,6);
 function setup(){const host=store.createSession(),sid=host.sessionId;store.transaction(d=>{d.sessions[sid].sharingMode='session-end';d.sessions[sid].sessionConsents={};});const code=store.data.sessions[sid].joinCode;return {host,sid,subject:store.join(code),photographer:store.join(code,'photographer'),code};}
 function capture(s,key){return store.capture(s.sid,s.photographer.token,{captureId:key,expectedVersion:store.data.sessions[s.sid].version},'test.jpg');}
 const s=setup();
 assert.throws(()=>capture(s,'capture-before'),e=>e.statusCode===409);
 assert.throws(()=>store.respondSessionShare(s.sid,s.photographer.token,true,VERSION),e=>e.statusCode===403);
 for(const c of [s.host,s.subject])store.respondSessionShare(s.sid,c.token,true,VERSION);
 const first=capture(s,'capture-first'),draft=capture(s,'capture-draft'),deleted=capture(s,'capture-deleted');
 store.decide(s.sid,s.photographer.token,first.id,'saved');store.decide(s.sid,s.photographer.token,deleted.id,'deleted');
 assert.equal(Object.keys(store.data.jobs).length,0,'never send before session closes');
 assert.throws(()=>store.join(s.code),e=>e.statusCode===409);
 assert.throws(()=>store.respondShare(s.sid,s.host.token,first.id,true,VERSION,'old'),e=>e.statusCode===409);
 store.mutate(s.sid,s.host.token,'close',{});
 assert.equal(Object.keys(store.data.jobs).length,1);
 store.decide(s.sid,s.photographer.token,draft.id,'saved');
 assert.equal(Object.keys(store.data.jobs).length,2,'late confirmation after close is queued');
 store.decide(s.sid,s.photographer.token,draft.id,'saved');
 assert.equal(Object.keys(store.data.jobs).length,2,'no duplicates');
 store=new Store(root,6);assert.equal(Object.keys(store.data.jobs).length,2,'queue survives restart');
 const n=setup();store.respondSessionShare(n.sid,n.host.token,true,VERSION);store.respondSessionShare(n.sid,n.subject.token,false,VERSION);
 const p=capture(n,'capture-private');store.decide(n.sid,n.photographer.token,p.id,'saved');store.mutate(n.sid,n.host.token,'close',{});
 assert.equal(store.data.photos[p.id].shareStatus,'not-shared');assert.equal(Object.keys(store.data.jobs).length,2,'one refusal means no sharing');
 const auto=store.createSession(),sid=auto.sessionId;
 const photographer=store.join(store.data.sessions[sid].joinCode,'photographer');
 const photo=store.capture(sid,photographer.token,{captureId:'capture-explained',expectedVersion:store.data.sessions[sid].version},'test.jpg');
 assert.deepEqual(photo.shareConsents,{});assert.equal(photo.shareConsentVersion,null);
 store.decide(sid,photographer.token,photo.id,'saved');
 assert.equal(Object.keys(store.data.jobs).length,2);
 store.mutate(sid,auto.token,'close',{});
 assert.equal(Object.keys(store.data.jobs).length,3);
 assert.equal(store.data.photos[photo.id].shareStatus,'queued');
 console.log('Session sharing passed: consent gate, refusal, end-only queue, late save, deletion, deduplication, restart and role checks');
} finally {fs.rmSync(root,{recursive:true,force:true});}
