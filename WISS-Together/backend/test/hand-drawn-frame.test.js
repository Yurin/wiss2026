const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const sharp = require('sharp');
const {createWiss} = require('../../../shared/router');
(async () => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'together-frame-'));
 const wiss=createWiss({root,noWorker:true,env:{WISS_OPERATOR_TOKEN:'test-only'}});
 const app=express();app.use('/api/wiss',wiss.router);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${server.address().port}/api/wiss`;
 try {
  const reference=await sharp({create:{width:400,height:300,channels:3,background:'white'}}).jpeg().toBuffer();
  const frame=await sharp(Buffer.from('<svg width="400" height="300"><rect x="20" y="20" width="100" height="100" fill="none" stroke="white" stroke-width="5"/></svg>')).png().toBuffer();
  const submit=async(img,include=true)=>{
   const body=new FormData();body.set('name','手書き');body.set('subjectCount','2');body.set('rightsConfirmed','true');
   body.set('reference',new Blob([reference],{type:'image/jpeg'}),'reference.jpg');
   if(include)body.set('frame',new Blob([img],{type:'image/png'}),'frame.png');
   return fetch(base+'/operator/library',{method:'POST',headers:{Authorization:'Bearer test-only'},body});
  };
  let response=await submit(frame);assert.equal(response.status,201);const ref=await response.json();
  assert.equal(ref.variants.length,1);assert.equal(ref.variants[0].kind,'frame');
  assert.equal((await fetch(new URL(ref.variants[0].imageURL,base))).status,200);
  const library=await (await fetch(base+'/library')).json();assert.equal(library.length,1);
  response=await submit(reference);assert.equal(response.status,400,'opaque frame rejected');
  response=await submit(frame,false);assert.equal(response.status,400,'missing frame rejected');
  console.log('Hand-drawn frame: two-file registration, listing, image delivery, transparency and required-file checks passed');
 } finally {wiss.close();await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
