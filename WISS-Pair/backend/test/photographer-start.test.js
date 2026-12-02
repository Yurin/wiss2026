const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.resolve(__dirname, '../../photographer/index.html'), 'utf8');
const source = fs.readFileSync(path.resolve(__dirname, '../../photographer/script.js'), 'utf8');
function element() {
  return {hidden: false, style: {}, dataset: {}, value:'0.5', handlers:{}, classList:{toggle(){},add(){},remove(){}},
    addEventListener(type, fn){this.handlers[type]=fn;},removeEventListener(){},setAttribute(){},appendChild(){},
    getContext(){return {};},getBoundingClientRect(){return {width:300,height:400};}};
}
async function run() {
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1],element()]));
  const selectors = new Map();
  const controls = [element(),element()];
  const calls = [], errors = [], requests = [];
  class Socket {static OPEN=1;static CONNECTING=0;constructor(url){calls.push(url);this.readyState=1;}addEventListener(){}send(){}close(){}}
  const context = vm.createContext({
    document: {getElementById:id=>elements.get(id) || null,querySelector:q=>{if(!selectors.has(q))selectors.set(q,element());return selectors.get(q);},querySelectorAll:()=>controls,createElement:element,addEventListener(){},visibilityState:'visible'},
    window: {location:{protocol:'https:',host:'photo-interface.com:8443',search:'?sessionId=start-test'},addEventListener(){}},
    navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[]})}},
    localStorage:{getItem:()=>null,setItem(){}},WebSocket:Socket,URL,URLSearchParams,AbortController,
    console:{log(){},info(){},warn(){},error:e=>errors.push(String(e))},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},
    fetch:async(url, options)=>{calls.push(url);requests.push({url,options});return {ok:true,json:async()=>({success:true,files:[],guide:null})};},
  });
  vm.runInContext(source,context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
  assert.ok(elements.get('captureBtn').handlers.click);
  assert.ok(elements.get('endCaptureBtn').handlers.click);
  assert.equal(elements.get('capturePanel').hidden,false);
  assert.ok(elements.get('video').srcObject);
  assert.ok(calls.some(url=>url.includes('/ws/session')));
  assert.ok(calls.some(url=>url.includes('/ws/video') && url.includes('role=sender')), 'live sharing starts automatically');
  assert.ok(!elements.has('shareLiveBtn'));
  assert.ok(!elements.has('sendBtn'));
  assert.ok(calls.every(url=>!/(experiments|research|participant)/.test(url)));
  assert.ok(controls.every(e=>e.hidden===false));
  assert.ok(!requests.some(r=>r.url.endsWith('/photos/share')), 'no final photo delivery during capture');
  // Exercise the actual click handler with independently controlled upload/analysis.
  elements.get('video').videoWidth=900; elements.get('video').videoHeight=1200;
  elements.get('canvas').getContext=()=>({drawImage(){}});
  elements.get('canvas').toDataURL=()=>"data:image/jpeg;base64,test";
  context.crypto={randomUUID:()=>"capture-test"};
  vm.runInContext(`
    updateThumbnails = () => {};
    updatePhotoCount = () => {};
    photographerGuidanceEnabled = () => false;
    var releaseUpload, releaseAnalysis;
    uploadDraftAndAnalyze = async record => {
      await new Promise(resolve => { releaseUpload = resolve; });
      record.analysisPromise = new Promise(resolve => { releaseAnalysis = resolve; });
    };
  `,context);
  const click=elements.get('captureBtn').handlers.click;
  const first=click();
  assert.equal(elements.get('captureBtn').disabled,true);
  assert.equal(elements.get('captureBusyStatus').hidden,false);
  await click();
  assert.equal(vm.runInContext('photos.length',context),1,'double click ignored while upload pending');
  vm.runInContext('releaseUpload()',context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(elements.get('captureBtn').disabled,true,'must wait for analysis, not just upload');
  await click();
  assert.equal(vm.runInContext('photos.length',context),1);
  vm.runInContext('releaseAnalysis()',context);
  await first;
  assert.equal(elements.get('captureBtn').disabled,false);
  assert.equal(elements.get('captureBusyStatus').hidden,true);
  vm.runInContext('uploadDraftAndAnalyze = async record => { record.analysisStatus = "failed"; }',context);
  await click();
  assert.equal(elements.get('captureBtn').disabled,false,'failure unlocks shutter');
  vm.runInContext('uploadDraftAndAnalyze = async record => { sessionEndRequested = true; }',context);
  await click();
  assert.equal(elements.get('captureBtn').disabled,true,'ending must not reenable shutter');
  vm.runInContext('sessionEndRequested = false',context);
  vm.runInContext(`
    var adviceSounds = 0;
    playAdviceSound = () => { adviceSounds++; };
    renderRoleGuidance = () => {};
    photographerGuidanceEnabled = () => true;
    photos = [{captureSequence:10, deleted:false}];
    latestDisplayedCaptureSequence = null;
    displayCompletedAnalysis(photos[0], {analysisId:"analysis-test",captureSequence:10});
    displayCompletedAnalysis(photos[0], {analysisId:"analysis-test",captureSequence:10});
  `,context);
  assert.equal(vm.runInContext('adviceSounds',context),1,'HTTP and WebSocket result must sound only once');
  vm.runInContext('displayCompletedAnalysis(photos[0], {analysisId:"stale",captureSequence:9})',context);
  assert.equal(vm.runInContext('adviceSounds',context),1,'stale result must not sound');
  vm.runInContext('photos = [{draftStatus:"ready", draftPhotoId:"first.jpg"}, {draftStatus:"ready", draftPhotoId:"second.jpg"}]', context);
  await context.handleSessionEnded();
  const delivery = requests.find(r=>r.url.endsWith('/photos/share'));
  assert.ok(delivery, 'ending delivers photos');
  assert.ok(requests.findIndex(r=>r.url.endsWith('/end')) < requests.indexOf(delivery));
  assert.equal(JSON.parse(requests.filter(r=>r.url.endsWith('/delivery')).at(-1).options.body).status, 'complete');
  assert.deepEqual(JSON.parse(delivery.options.body).photoIds,['first.jpg','second.jpg']);
  assert.equal(vm.runInContext('photos.length',context),0);
  assert.equal(elements.get('thankYouPanel').hidden,false);
  console.log('photographer startup/end passed: auto live sharing, no send buttons, all photos delivered at end');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
