const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../../../shared/store');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'together-authority-'));
try {
 const store=new Store(root,6), host=store.createSession();
 const session=store.data.sessions[host.sessionId];
 const subject=store.join(session.joinCode), photographer=store.join(session.joinCode,'photographer');
 store.transaction(d=>{d.references.test={id:'test',status:'published',name:'test',subjectCount:2,variants:[{id:'frame-test',kind:'frame'}]};});
 const change=(token,frameId)=>store.mutate(host.sessionId,token,'active-frame',{frameId,expectedVersion:store.data.sessions[host.sessionId].version});
 change(host.token,'frame-test');
 for(const token of [subject.token,photographer.token]) {
  for(const frame of ['frame-test',null]) assert.throws(()=>change(token,frame),e=>e.statusCode===403);
 }
 for(const action of ['representative','proposals']) for(const token of [host.token,subject.token,photographer.token]) {
  assert.throws(()=>store.mutate(host.sessionId,token,action,{subjectId:subject.subjectId,frameId:'frame-test'}),e=>e.statusCode===403);
 }
 change(host.token,null);
 store.mutate(host.sessionId,host.token,'close',{});
 const next=store.createSession();
 assert.notEqual(next.sessionId,host.sessionId);
 assert.notEqual(store.data.sessions[next.sessionId].joinCode,session.joinCode);
 assert.equal(store.data.sessions[next.sessionId].closed,undefined);
 assert.equal(store.data.sessions[next.sessionId].activeFrameId,null);
 assert.equal(store.data.sessions[host.sessionId].closed,true);
 console.log('Host-only frame selection and isolated new sessions passed');
} finally {fs.rmSync(root,{recursive:true,force:true});}
