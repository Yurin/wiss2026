import { $, api, socketUrl, draw43, blobOf } from './common.js';
let credentials = JSON.parse(localStorage.getItem('wiss-production-multi-photographer') || 'null');
let state, ws, stream, uploading = false, stopped = false;
const landscape = window.matchMedia('(orientation: landscape)');
function updateOrientation() {
  $('orientationNotice').hidden = landscape.matches || !!state?.closed;
  $('capture').disabled = !canCapture();
}
function canCapture() {
  return landscape.matches && !!stream && !uploading && !!state && !state.closed && state.subjects.length > 0 && state.consentReady !== false && state.shotCount < state.shotLimit;
}
landscape.addEventListener('change', updateOrientation);
updateOrientation();
const guard = fn => async () => { $('error').textContent = ''; try { await fn(); } catch (e) { $('error').textContent = e.message; } };
const request = (path = '', opts = {}) => api(`/sessions/${credentials.sessionId}${path}`, { token: credentials.token, ...opts });
function render(s) {
  state = s;
  $('consentStatus').textContent = s.sharingMode === 'session-end' ? (s.consentReady ? (s.sessionWillShare ? '終了時に公式共有' : '公式共有なし') : `共有設定の回答待ち ${s.consentAnsweredCount}/${s.subjects.length}人`) : '';
  if (s.closed) {
    stopped = true; ws?.close(); stream?.getTracks().forEach(t => t.stop()); stream = null;
    $('connection').textContent = '撮影終了';
  }
  $('camera').disabled = s.closed;
  $('start').hidden = true; $('session').hidden = s.closed; $('finished').hidden = !s.closed;
  $('shots').textContent = `撮影 ${s.shotCount}/${s.shotLimit}回`;
  $('joinCode').textContent = s.joinCode;
  $('mode').textContent = s.mode === 'free' ? '自由撮影 / フレームなし' : s.reference?.name || 'フレーム撮影';
  const variant = s.reference?.variants.find(v => v.id === s.activeFrameId);
  $('overlay').hidden = !variant;
  if (variant) $('overlay').src = variant.imageURL;
  showReference(s.reference?.imageURL || null);
  $('subjects').textContent = s.subjects.map((p, i) => `${i + 1}人目 ${p.connected ? '● 接続中' : '○ 未接続'}${p.id === s.hostId ? ' / 作成者' : ''}`).join('\n') || '参加を待っています';
  updateOrientation();
}
// Small top-left reference, as on the WISS Pair photographer screen.
let referenceURL = null;
function showReference(url) {
  if (referenceURL === url) return;
  referenceURL = url; $('reference').hidden = true;
  if (!url) { $('reference').removeAttribute('src'); return; }
  $('reference').onload = () => { $('reference').hidden = false; };
  $('reference').onerror = () => { $('reference').hidden = true; };
  $('reference').src = url;
}
function connect() {
  if (stopped) return;
  ws = new WebSocket(socketUrl(credentials));
  ws.onopen = () => { $('connection').textContent = '接続中'; };
  ws.onmessage = e => { if (typeof e.data === 'string') { const p = JSON.parse(e.data); if (p.type === 'state') render(p.session); } };
  ws.onclose = e => { $('connection').textContent = '未接続'; if (e.code === 4000) { stopped = true; $('error').textContent = '別の画面で接続されました。この画面を閉じてください。'; return; } if (!stopped) setTimeout(connect, 2000); };
}
async function initialize() {
  render(await request());
  const links = await request('/links'); $('joinQR').src = links.joinQR;
  if (!state.closed) connect();
}
const invitationCode = location.hash.slice(1);
$('photographerCode').value = invitationCode;
if (invitationCode && credentials?.joinCode !== invitationCode.toUpperCase()) { credentials = null; localStorage.removeItem('wiss-production-multi-photographer'); }
history.replaceState(null, '', location.pathname + location.search);
$('join').onclick = guard(async () => { credentials = await api('/join', { method: 'POST', body: { joinCode: $('photographerCode').value.trim(), role: 'photographer' } }); stopped = false; credentials.joinCode = $('photographerCode').value.trim().toUpperCase(); localStorage.setItem('wiss-production-multi-photographer', JSON.stringify(credentials)); await initialize(); });
$('camera').onclick = guard(async () => {
  stream?.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } }, audio: false });
  $('video').srcObject = stream; await $('video').play(); render(state);
});
const liveCanvas = document.createElement('canvas'); let sending = false;
setInterval(async () => {
  if (!stream || sending || ws?.readyState !== WebSocket.OPEN || ws.bufferedAmount > 512 * 1024 || !$('video').videoWidth) return;
  sending = true;
  try { draw43($('video'), liveCanvas, 640); const blob = await blobOf(liveCanvas); if (blob && ws.readyState === WebSocket.OPEN) ws.send(blob); } finally { sending = false; }
}, 150);
$('capture').onclick = guard(async () => {
  if (!canCapture()) return;
  uploading = true; render(state);
  try {
    const c = document.createElement('canvas'); draw43($('video'), c);
    const form = new FormData(); form.append('captureId', crypto.randomUUID()); form.append('expectedVersion', state.version); form.append('photo', await blobOf(c), 'capture.jpg');
    await request('/photos', { method: 'POST', body: form });
  } finally { uploading = false; updateOrientation(); }
  render(await request());
});

$('end').onclick = guard(async () => {
  stopped = true; ws?.close(); stream?.getTracks().forEach(t => t.stop());
  localStorage.removeItem('wiss-production-multi-photographer'); location.reload();
});
setInterval(() => { if (credentials && !stopped) request().then(render).catch(e => { $('error').textContent = e.message; }); }, 5000);
if (credentials) guard(initialize)();
