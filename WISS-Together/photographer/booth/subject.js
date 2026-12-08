import { $, api, element, socketUrl } from './common.js';
const key = 'wiss-production-multi-subject';
let credentials; try { credentials = JSON.parse(localStorage.getItem(key) || 'null'); } catch { localStorage.removeItem(key); }
let state, socket, stopped = false, liveURL, busy = false;
const request = (path = '', options = {}) => api(`/sessions/${credentials.sessionId}${path}`, { token: credentials.token, ...options });
function button(label, action) {
  const b = element('button', label);
  b.onclick = async () => { if (busy) return; busy = true; b.disabled = true; $('error').textContent = ''; try { await action(); } catch (e) { $('error').textContent = e.message; } finally { busy = false; b.disabled = false; } };
  return b;
}
async function mutate(action, body, method = 'POST') { await request('/' + action, { method, body }); await refresh(); }
function render(s) {
  state = s;
  if (s.closed) {
    stopped = true; socket?.close(); $('live').hidden = true;
    $('session').hidden = true; $('finished').hidden = false; $('connection').textContent = '';
    return;
  }
  $('session').hidden = false;
  const consentPanel = $('sessionConsent');
  consentPanel.replaceChildren();
  consentPanel.hidden = s.sharingMode !== 'session-end';
  if (s.sharingMode === 'session-end') {
    if (s.ownSessionConsent === null && !s.closed) {
      consentPanel.append(element('h2','撮影前に共有を選択'), element('p',s.sharePolicy.text));
      for (const [label,share] of [['同意して、終了時に全写真を共有',true],['共有しないで撮影する',false]]) {
        consentPanel.append(button(label,()=>mutate('session-consent',{share,statementVersion:s.sharePolicy.version})));
      }
    } else consentPanel.append(element('p',s.consentReady ? (s.sessionWillShare ? '終了時に全写真を公式アルバムへ共有します' : '公式アルバムへ共有しません') : `全員の回答待ち ${s.consentAnsweredCount}/${s.subjects.length}人`));
  }

  $('title').textContent = s.reference?.name || '自由撮影';
  $('shots').textContent = `撮影 ${s.shotCount}/${s.shotLimit}回`;
  $('members').textContent = `被写体 ${s.subjects.length}/6人 · 被写体として参加中`;
  $('reference').hidden = !s.reference; if (s.reference) $('reference').src = s.reference.imageURL;
  const variant = s.reference?.variants.find(v => v.id === s.activeFrameId);
  $('overlay').hidden = !variant; if (variant) $('overlay').src = variant.imageURL;
}
async function refresh() { if (credentials && !stopped) render(await request()); }
function connect() {
  if (stopped) return;
  const ws = new WebSocket(socketUrl(credentials)); socket = ws;
  ws.onopen = () => { $('connection').textContent = '接続中'; };
  ws.onmessage = e => {
    if (typeof e.data === 'string') { const data = JSON.parse(e.data); if (data.type === 'state') render(data.session); }
    else { if (liveURL) URL.revokeObjectURL(liveURL); liveURL = URL.createObjectURL(e.data); $('live').src = liveURL; $('live').hidden = false; }
  };
  ws.onclose = e => { if (e.code === 4000) { stopped = true; $('connection').textContent = '別の画面で接続されました'; } if (!stopped) { $('connection').textContent = '再接続中'; setTimeout(connect, 2000); } };
}
const leave = () => { stopped = true; socket?.close(); localStorage.removeItem(key); location.href = 'join.html'; };
$('reset').onclick = () => { if (confirm('参加情報をリセットしますか？リセットすると再接続資格を失います。')) leave(); };
$('leave').onclick = leave;
if (!credentials) { $('missing').hidden = false; $('connection').textContent = ''; }
else {
  (async () => { await refresh(); if (!stopped) connect(); })().catch(e => { $('error').textContent = e.message; });
  setInterval(() => { if (!busy) refresh().catch(e => { $('error').textContent = e.message; }); }, 4000);
}
