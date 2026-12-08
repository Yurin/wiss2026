// Pair conference-album delivery through the venue worker (IMMICH_DELIVERY_MODE=venue).
// Unit part: AlbumSharing lease/report/expiry/operator logic.
// End-to-end part: real Pair server + real shared/venue-worker.js + mock Immich.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { AlbumSharing, CONSENT_VERSION } = require('../album-sharing');

const backendDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(backendDir, '..', '..');
const ALBUM = 'd37c0696-380a-44e0-a9b8-4ae8e8a31f6f';
const ASSET = '33333333-3333-4333-8333-333333333333';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer(); probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(e => e ? reject(e) : resolve(port)); });
  });
}
async function until(fn, label, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) { const v = await fn(); if (v) return v; await sleep(200); }
  throw new Error(`timeout: ${label}`);
}

async function unit() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiss-pair-venue-unit-'));
  try {
    const env = { IMMICH_ALBUM_ID: ALBUM, IMMICH_ENABLED: 'true', IMMICH_DELIVERY_MODE: 'venue', IMMICH_MAX_ATTEMPTS: '5', WISS_WORKER_LEASE_MS: '300000' };
    const sessions = path.join(root, 'sessions');
    const dir = sid => path.join(sessions, sid);
    const album = new AlbumSharing(root, env, { upload: async () => { throw new Error('backend upload must not run in venue mode'); } });
    assert.equal(album.policy().ready, true, 'venue mode is ready without an Immich key on the backend');
    album.consent('s1', true, CONSENT_VERSION);
    fs.mkdirSync(path.join(dir('s1'), 'photos'), { recursive: true });
    fs.writeFileSync(path.join(dir('s1'), 'photos', 'a.jpg'), 'image-a');
    fs.writeFileSync(path.join(dir('s1'), 'session-lifecycle.json'), JSON.stringify({ status: 'ended' }));
    album.scan(dir); await album.tick();
    assert.equal(album.status('s1', 'a.jpg'), 'queued', 'backend does not send in venue mode');

    // Hold / disabled / paused never hand out photos.
    env.IMMICH_DELIVERY_MODE = 'hold';
    assert.throws(() => album.claim(), e => e.statusCode === 409);
    env.IMMICH_DELIVERY_MODE = 'venue'; env.IMMICH_ENABLED = 'false';
    assert.equal(album.claim(), null);
    env.IMMICH_ENABLED = 'true'; album.setPaused(true);
    assert.equal(album.claim(), null); album.setPaused(false);

    const job = album.claim();
    assert.ok(job && job.lease && job.imageURL.startsWith('/api/wiss/worker/jobs/'));
    assert.equal(album.status('s1', 'a.jpg'), 'uploading');
    assert.equal(album.claim(), null, 'a leased job is not handed out twice');
    assert.throws(() => album.workerImage(job.id, 'wrong-lease'), e => e.statusCode === 409);
    assert.equal(fs.readFileSync(album.workerImage(job.id, job.lease), 'utf8'), 'image-a');
    assert.throws(() => album.report(job.id, job.lease, 'complete'), /画像ID/);
    album.report(job.id, job.lease, 'asset-uploaded', { assetId: ASSET });
    assert.equal(album.status('s1', 'a.jpg'), 'album-adding');
    // Worker dies before album registration: lease expiry resumes album-only.
    album.store.transaction(d => { d.jobs[job.id].workerLeaseUntil = Date.now() - 1; });
    album.expireLeases();
    assert.equal(album.store.data.jobs[job.id].status, 'failed');
    assert.equal(album.status('s1', 'a.jpg'), 'retry');
    album.store.transaction(d => { d.jobs[job.id].nextAttemptAt = 0; });
    const again = album.claim();
    assert.equal(again.assetId, ASSET, 'resumes with the stored Immich asset ID');
    album.report(again.id, again.lease, 'complete');
    assert.equal(album.status('s1', 'a.jpg'), 'complete');
    await album.tick();
    assert.equal(fs.readdirSync(path.join(album.store.root, 'assets')).length, 0, 'private copy removed after success');

    // Worker dies mid-upload (no asset ID): result is uncertain until an operator resolves it.
    album.consent('s2', true, CONSENT_VERSION);
    fs.mkdirSync(path.join(dir('s2'), 'photos'), { recursive: true });
    fs.writeFileSync(path.join(dir('s2'), 'photos', 'b.jpg'), 'image-b');
    fs.writeFileSync(path.join(dir('s2'), 'session-lifecycle.json'), JSON.stringify({ status: 'ended' }));
    album.scan(dir);
    const second = album.claim();
    album.store.transaction(d => { d.jobs[second.id].workerLeaseUntil = Date.now() - 1; });
    album.expireLeases();
    assert.equal(album.status('s2', 'b.jpg'), 'uncertain');
    assert.equal(album.claim(), null, 'uncertain jobs are never re-sent automatically');
    assert.throws(() => album.report(second.id, second.lease, 'complete'), e => e.statusCode === 404, 'expired lease cannot report');
    album.resolve(second.id, 'retry');
    const third = album.claim();
    assert.equal(third.id, second.id);
    album.report(third.id, third.lease, 'retry', { error: 'HTTP 503' });
    assert.equal(album.status('s2', 'b.jpg'), 'retry');

    // Restart keeps venue state; a restarted backend does not reset a live venue lease.
    album.store.transaction(d => { d.jobs[third.id].nextAttemptAt = 0; });
    const fourth = album.claim();
    const restarted = new AlbumSharing(root, env);
    assert.equal(restarted.store.data.jobs[fourth.id].status, 'running');
    restarted.report(fourth.id, fourth.lease, 'attention', { error: 'HTTP 403' });
    assert.equal(restarted.status('s2', 'b.jpg'), 'attention');
    restarted.resolve(fourth.id, 'already-complete');
    assert.equal(restarted.status('s2', 'b.jpg'), 'complete');
    console.log('venue unit passed: modes, pause, lease, album-only resume, uncertain, operator resolve, restart');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

async function endToEnd() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wiss-pair-venue-e2e-'));
  const received = { uploads: [], albums: [] };
  const immich = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.headers['x-api-key'] !== 'venue-only-key' && req.url !== '/api/server/ping') { res.writeHead(401); return res.end('{}'); }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/api/server/ping') return res.end('{"res":"pong"}');
      if (req.method === 'POST' && req.url === '/api/assets') { received.uploads.push(body.length); return res.end(JSON.stringify({ id: ASSET, status: 'created' })); }
      if (req.method === 'PUT' && req.url === '/api/albums/assets') { received.albums.push(JSON.parse(body)); return res.end('{"success":true}'); }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => immich.listen(0, '127.0.0.1', r));
  const port = await availablePort();
  const base = `http://127.0.0.1:${port}`;
  const workerToken = `worker-${randomUUID()}`, operatorToken = `operator-${randomUUID()}`;
  const server = spawn(process.execPath, ['server.js'], { cwd: backendDir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    HOST: '127.0.0.1', PORT: String(port), WISS_DATA_DIR: dataRoot, IMMICH_ENABLED: 'true', IMMICH_DELIVERY_MODE: 'venue',
    IMMICH_API_URL: '', IMMICH_API_KEY: '', IMMICH_ALBUM_ID: ALBUM, WISS_WORKER_TOKEN: workerToken, WISS_OPERATOR_TOKEN: operatorToken } });
  let serverLog = ''; server.stderr.on('data', c => { serverLog += c; });
  let worker = null, workerLog = '';
  try {
    await until(async () => (await fetch(`${base}/health`).catch(() => null))?.ok, 'server start');
    // Credentials are enforced.
    assert.equal((await fetch(`${base}/api/wiss/worker/jobs/claim`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${base}/api/wiss/worker/jobs/claim`, { method: 'POST', headers: { Authorization: `Bearer ${operatorToken}` } })).status, 401);
    assert.equal((await fetch(`${base}/api/wiss/operator/dashboard`, { headers: { Authorization: `Bearer ${workerToken}` } })).status, 401);
    const policy = await (await fetch(`${base}/api/album-sharing?sessionId=x`)).json();
    assert.equal(policy.ready, true); assert.equal(Object.hasOwn(policy, 'apiKey'), false);
    const admin = await fetch(`${base}/admin/`);
    assert.equal(admin.status, 200); assert.match(await admin.text(), /WISS Pair 運営/);

    const sid = `venue-${randomUUID()}`;
    const consent = await fetch(`${base}/api/session/${sid}/album-consent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agreed: true, version: policy.version }) });
    assert.equal(consent.status, 200);
    const photos = path.join(dataRoot, 'uploads', sid, 'photos');
    fs.mkdirSync(photos, { recursive: true });
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 1), Buffer.from([0xff, 0xd9])]);
    fs.writeFileSync(path.join(photos, 'photo_0.jpg'), jpeg);
    fs.writeFileSync(path.join(photos, 'photo_1.jpg'), jpeg);
    fs.writeFileSync(path.join(dataRoot, 'uploads', sid, 'session-lifecycle.json'), JSON.stringify({ status: 'ended' }));

    worker = spawn(process.execPath, [path.join(repoRoot, 'shared', 'venue-worker.js')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      WISS_BACKEND_URL: base, WISS_WORKER_TOKEN: workerToken, IMMICH_API_URL: `http://127.0.0.1:${immich.address().port}/api`,
      IMMICH_API_KEY: 'venue-only-key', IMMICH_ALBUM_ID: ALBUM, WISS_WORKER_POLL_MS: '200' } });
    worker.stdout.on('data', c => { workerLog += c; }); worker.stderr.on('data', c => { workerLog += c; });
    const auth = { headers: { Authorization: `Bearer ${operatorToken}` } };
    const dash = await until(async () => { const d = await (await fetch(`${base}/api/wiss/operator/dashboard`, auth)).json(); return d.counts?.complete === 2 && d; }, 'two photos shared');
    assert.equal(dash.mode, 'venue'); assert.equal(received.uploads.length, 2); assert.equal(received.albums.length, 2);
    assert.deepEqual(received.albums[0], { albumIds: [ALBUM], assetIds: [ASSET] });
    const list = await (await fetch(`${base}/api/photos?sessionId=${sid}`)).json();
    assert.equal(list.files.length, 2);
    assert.ok(list.files.every(p => p.albumShareStatus === 'complete'), 'iOS photo list shows complete');
    await until(() => fs.readdirSync(path.join(dataRoot, 'album-sharing', 'assets')).length === 0, 'private copies removed');
    console.log('venue e2e passed: Pair server + shared venue worker + mock Immich, auth, admin page, cleanup');
  } catch (e) { console.error(serverLog); console.error(workerLog); throw e; }
  finally {
    worker?.kill(); server.kill(); immich.close();
    await sleep(200); fs.rmSync(dataRoot, { recursive: true, force: true });
  }
}

(async () => { await unit(); await endToEnd(); })().catch(e => { console.error(e); process.exitCode = 1; });
