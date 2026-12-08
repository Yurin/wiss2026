import { $, api } from './common.js';
$('code').value = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const key = 'wiss-production-multi-subject';
let busy = false;
// Join as photographer here so the camera page opens directly, without a second join step.
$('photographer').onclick = async () => {
  if (busy) return;
  busy = true; $('subject').disabled = $('photographer').disabled = true; $('error').textContent = '';
  try {
    const code = $('code').value.trim().toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(code)) throw new Error('参加コードを確認してください');
    const photographerKey = 'wiss-production-multi-photographer';
    let saved = null; try { saved = JSON.parse(localStorage.getItem(photographerKey) || 'null'); } catch {}
    if (saved?.joinCode !== code) {
      const credentials = await api('/join', { method: 'POST', body: { joinCode: code, role: 'photographer' } });
      localStorage.setItem(photographerKey, JSON.stringify({ ...credentials, joinCode: code }));
    }
    location.href = './';
  } catch (error) { $('error').textContent = error.message; }
  finally { busy = false; $('subject').disabled = $('photographer').disabled = false; }
};
$('subject').onclick = async () => {
  if (busy) return;
  busy = true; $('subject').disabled = $('photographer').disabled = true; $('error').textContent = '';
  try {
    const code = $('code').value.trim().toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(code)) throw new Error('参加コードを確認してください');
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (saved?.joinCode === code) { location.href = 'subject.html'; return; }
    if (saved && !confirm('別のセッションの参加情報を置き換えますか？')) return;
    const credentials = await api('/join', { method: 'POST', body: { joinCode: code, role: 'subject' } });
    localStorage.setItem(key, JSON.stringify({ ...credentials, joinCode: code }));
    location.href = 'subject.html';
  } catch (error) { $('error').textContent = error.message; }
  finally { busy = false; $('subject').disabled = $('photographer').disabled = false; }
};
