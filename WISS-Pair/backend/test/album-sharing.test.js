const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AlbumSharing, CONSENT_VERSION } = require('../album-sharing');
async function run() {
 const root = fs.mkdtempSync(path.join(os.tmpdir(),'wiss-album-test-'));
 const env = {IMMICH_ALBUM_ID:'d37c0696-380a-44e0-a9b8-4ae8e8a31f6f',IMMICH_DELIVERY_MODE:'hold',IMMICH_ENABLED:'false'};
 let uploads=0, adds=0, failAlbum=false;
 const adapters={upload:async(job,file)=>{uploads++;assert.ok(fs.existsSync(file));return {id:'11111111-1111-4111-8111-111111111111'};},addToAlbum:async()=>{adds++;if(failAlbum)throw Object.assign(new Error('temporary failure'),{status:500});}};
 const dir=sid=>path.join(root,'sessions',sid);
 const photo=(sid,name)=>{fs.mkdirSync(path.join(dir(sid),'photos'),{recursive:true});fs.writeFileSync(path.join(dir(sid),'photos',name),'image');};
 const end=sid=>fs.writeFileSync(path.join(dir(sid),'session-lifecycle.json'),JSON.stringify({status:'ended'}));
 try {
  let album = new AlbumSharing(root,env,adapters);
  assert.throws(()=>album.consent('yes',true,'stale'));
  album.consent('yes',true,CONSENT_VERSION);
  album.consent('no',false,CONSENT_VERSION);
  assert.throws(()=>album.consent('yes',false,CONSENT_VERSION));
  photo('yes','one.jpg');photo('yes','two.jpg');photo('no','private.jpg');photo('unanswered','private.jpg');
  album.scan(dir);assert.equal(Object.keys(album.store.data.jobs).length,0,'never queue before end');
  end('yes');end('no');end('unanswered');
  assert.equal(album.needsSource('yes',path.join(dir('yes'),'photos')),true);
  album.scan(dir);await album.tick();
  assert.equal(uploads,0,'hold sends nothing');assert.equal(Object.keys(album.store.data.jobs).length,2);
  assert.equal(album.status('no','private.jpg'),'not-shared');assert.equal(album.status('unanswered','private.jpg'),'not-shared');
  assert.equal(album.needsSource('yes',path.join(dir('yes'),'photos')),false);
  assert.throws(()=>album.queue('yes',['../escape.jpg'],true,CONSENT_VERSION,()=>''));
  album.scan(dir);assert.equal(Object.keys(album.store.data.jobs).length,2,'no duplicate jobs');
  fs.rmSync(dir('yes'),{recursive:true,force:true});
  album=new AlbumSharing(root,env,adapters);
  assert.equal(album.status('yes','one.jpg'),'queued','survives restart and session cleanup');
  Object.assign(env,{IMMICH_ENABLED:'true',IMMICH_DELIVERY_MODE:'backend',IMMICH_API_URL:'https://immich.example/api',IMMICH_API_KEY:'test-only'});
  failAlbum=true;await album.tick();assert.equal(uploads,2);assert.equal(album.status('yes','one.jpg'),'retry');
  for(const job of Object.values(album.store.data.jobs))album.integrations.update(job.id,{nextAttemptAt:0});
  failAlbum=false;await album.tick();assert.equal(uploads,2,'album retry must not upload images again');assert.equal(adds,4);
  assert.equal(album.status('yes','one.jpg'),'complete');assert.equal(fs.readdirSync(path.join(album.store.root,'assets')).length,0);
  photo('later','later.jpg');album.consent('later',true,CONSENT_VERSION);end('later');album.scan(dir);
  env.IMMICH_ALBUM_ID='22222222-2222-4222-8222-222222222222';await album.tick();assert.equal(uploads,2,'destination changes require review');
  console.log('album sharing passed: consent, opt-out, end-only queue, hold, restart, session TTL, retry, duplicate prevention, destination pinning');
 } finally {fs.rmSync(root,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
