const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { Store, check } = require('../../shared/store');
const { Integrations } = require('../../shared/integrations');

const CONSENT_VERSION = 'pair-auto-album-v1';
const CONSENT_TEXT = 'この撮影で撮り、削除せずに残した写真を、撮影終了時にまとめて学会アルバムに共有します。アルバムの閲覧者が写真を見られるようになります。写っている方の了承を得た写真だけを共有してください。共有しない場合も撮影と端末への保存は利用できます。接続先の準備ができていない場合は写真を保管し、準備後に送信します。';
const photoId = (sessionId, filename) => createHash('sha256').update(`${sessionId}\0${filename}`).digest('hex');

class AlbumSharing {
  constructor(root, env = process.env, adapters = {}) {
    this.env = env;
    // The conference album is fixed; its network endpoint can be configured later.
    if (!env.IMMICH_ALBUM_ID?.trim()) env.IMMICH_ALBUM_ID = 'd37c0696-380a-44e0-a9b8-4ae8e8a31f6f';
    this.store = new Store(path.join(root, 'album-sharing'), 1);
    this.integrations = new Integrations(this.store, env, adapters);
  }
  policy() {
    return { version: CONSENT_VERSION, text: CONSENT_TEXT,
      accepting: !!this.env.IMMICH_ALBUM_ID,
      // venue: the Immich endpoint and key live only on the venue worker PC.
      ready: this.env.IMMICH_ENABLED === 'true' && (this.integrations.mode() === 'venue' || (this.integrations.mode() === 'backend' && this.integrations.configured())) };
  }
  status(sessionId, filename) {
    return this.store.data.photos[photoId(sessionId, filename)]?.shareStatus || (this.store.data.sessions[sessionId]?.consent?.agreed ? (this.store.data.sessions[sessionId].queueError ? 'attention' : 'queued') : 'not-shared');
  }
  consent(sessionId, agreed, version) {
    check(typeof agreed === 'boolean' && version === CONSENT_VERSION, '共有の説明を確認して選択してください');
    if (agreed) check(this.policy().accepting, '学会アルバムの設定待ちです', 503);
    const current = this.store.data.sessions[sessionId]?.consent;
    if (current) { check(current.agreed === agreed, 'この撮影の共有設定は確定済みです。新しい撮影を開始してください', 409); return current; }
    return this.store.transaction(d => {
      const consent = { agreed, version, text: CONSENT_TEXT, at: new Date().toISOString() };
      d.sessions[sessionId] = { consent };
      return consent;
    });
  }
  needsSource(sessionId, directory) {
    if (!this.store.data.sessions[sessionId]?.consent?.agreed || !fs.existsSync(directory)) return false;
    return fs.readdirSync(directory).some(name => /\.(jpe?g|png|webp)$/i.test(name) && !this.store.data.photos[photoId(sessionId,name)]);
  }
  scan(sessionDirectory) {
    for (const [sessionId, session] of Object.entries(this.store.data.sessions)) {
      if (!session.consent?.agreed) continue;
      const dir = sessionDirectory(sessionId);
      const lifecyclePath = path.join(dir, 'session-lifecycle.json');
      if (!fs.existsSync(lifecyclePath) || JSON.parse(fs.readFileSync(lifecyclePath)).status !== 'ended') continue;
      const photos = path.join(dir, 'photos');
      if (!fs.existsSync(photos)) continue;
      const names = fs.readdirSync(photos).filter(name => /\.(jpe?g|png|webp)$/i.test(name) && !this.store.data.photos[photoId(sessionId,name)]);
      if (!names.length) continue;
      try {
        for (let offset = 0; offset < names.length; offset += 100) this.queue(sessionId, names.slice(offset,offset+100), true, CONSENT_VERSION, name => path.join(photos,name));
        this.store.transaction(d => { delete d.sessions[sessionId].queueError; });
      } catch {
        this.store.transaction(d => { d.sessions[sessionId].queueError = true; });
      }
    }
  }
  queue(sessionId, filenames, consent, version, resolvePhoto) {
    check(consent === true && version === CONSENT_VERSION, '共有の説明を確認し、同意してください');
    check(this.policy().accepting, '学会アルバムの設定待ちです', 503);
    check(Array.isArray(filenames) && filenames.length > 0 && filenames.length <= 100, '共有する写真を選んでください');
    const names = [...new Set(filenames)];
    const records = names.map(filename => {
      check(typeof filename === 'string' && filename === path.basename(filename) && /^[a-zA-Z0-9._-]+\.(jpe?g|png|webp)$/i.test(filename), '写真名が不正です');
      const id = photoId(sessionId, filename);
      if (this.store.data.photos[id]) return { id, filename, existing: true };
      const source = resolvePhoto(filename);
      check(source && fs.existsSync(source) && fs.statSync(source).isFile(), '共有できる撮影写真が見つかりません', 404);
      const stat = fs.statSync(source);
      return { id, filename, source, size: stat.size, capturedAt: new Date(stat.mtimeMs).toISOString(), asset: `${id}${path.extname(filename).toLowerCase()}` };
    });
    const newRecords = records.filter(r => !r.existing);
    check(this.integrations.storageUsage().bytes + newRecords.reduce((n,r) => n + r.size, 0) <= Number(this.env.WISS_STORAGE_LIMIT_BYTES || 2 * 1024 ** 3), '共有待ち写真の保存容量がいっぱいです。運営にお知らせください', 507);
    const copied = [];
    try {
      for (const record of newRecords) {
        const target = this.store.assetPath(record.asset);
        // An orphan from an interrupted queue request can safely be replaced.
        fs.copyFileSync(record.source, target);
        fs.chmodSync(target, 0o600);
        copied.push(target);
      }
      this.store.transaction(d => {
        for (const r of newRecords) {
          d.photos[r.id] = { id:r.id, sessionId, filename:r.filename, capturedAt:r.capturedAt, shareStatus:'queued', consent:this.store.data.sessions[sessionId]?.consent || { agreed:true, version, text:CONSENT_TEXT, at:new Date().toISOString() } };
          d.jobs[r.id] = { id:r.id, photoId:r.id, sessionId, destination:'immich', albumId:this.env.IMMICH_ALBUM_ID, asset:r.asset, status:'pending', attempts:0, nextAttemptAt:0 };
        }
      });
    } catch (error) { copied.forEach(file => fs.rmSync(file, {force:true})); throw error; }
    return records.map(r => ({ filename:r.filename, status:this.status(sessionId,r.filename) }));
  }
  // --- Venue worker delivery (IMMICH_DELIVERY_MODE=venue) ---------------------
  // Mirrors the Together backend's /api/wiss/worker protocol so the same
  // shared/venue-worker.js can deliver Pair photos from the venue network.
  maxAttempts() { return Number(this.env.IMMICH_MAX_ATTEMPTS || 5); }
  claim() {
    check(this.integrations.mode() === 'venue', '会場ワーカー配送モードではありません', 409);
    if (this.store.data.settings?.sharingPaused || this.env.IMMICH_ENABLED !== 'true') return null;
    let claimed = null;
    const job = Object.values(this.store.data.jobs).find(item => item.destination === 'immich' && ['pending','failed'].includes(item.status) &&
      item.nextAttemptAt <= Date.now() && item.attempts < this.maxAttempts() && item.albumId === this.env.IMMICH_ALBUM_ID &&
      fs.existsSync(this.store.assetPath(item.asset)));
    if (!job) return null;
    this.store.transaction(d => {
      const current = d.jobs[job.id], photo = d.photos[current.photoId];
      current.status = 'running'; current.routing = 'venue'; current.attempts++; current.error = null;
      current.workerLease = randomBytes(24).toString('base64url');
      current.workerLeaseUntil = Date.now() + Number(this.env.WISS_WORKER_LEASE_MS || 300000);
      if (photo) photo.shareStatus = current.immichAssetId ? 'album-adding' : 'uploading';
      claimed = { id: current.id, photoId: current.photoId, capturedAt: photo?.capturedAt || null, assetId: current.immichAssetId || null, lease: current.workerLease,
        imageURL: `/api/wiss/worker/jobs/${encodeURIComponent(current.id)}/image` };
    });
    return claimed;
  }
  workerJob(jobId, lease) {
    const job = this.store.data.jobs[jobId];
    check(job?.destination === 'immich' && job.status === 'running' && job.routing === 'venue', '処理中の会場ジョブが見つかりません', 404);
    const a = Buffer.from(String(lease || '')), b = Buffer.from(String(job.workerLease || ''));
    check(job.workerLeaseUntil > Date.now() && a.length === b.length && b.length > 0 && timingSafeEqual(a, b), '会場ジョブ資格の期限切れです', 409);
    return job;
  }
  workerImage(jobId, lease) {
    const job = this.workerJob(jobId, lease);
    const file = this.store.assetPath(job.asset);
    check(fs.existsSync(file), '共有待ちの写真が見つかりません', 404);
    return file;
  }
  report(jobId, lease, stage, body = {}) {
    const job = this.workerJob(jobId, lease);
    check(['asset-uploaded','complete','retry','uncertain','attention'].includes(stage), '処理段階が無効です');
    this.store.transaction(d => {
      const current = d.jobs[job.id], photo = d.photos[current.photoId] || {};
      if (stage === 'asset-uploaded') {
        check(typeof body.assetId === 'string' && /^[\da-f-]{36}$/i.test(body.assetId), 'Immich画像IDが不正です');
        current.immichAssetId = body.assetId; current.duplicate = body.duplicate === true; photo.shareStatus = 'album-adding';
      } else if (stage === 'complete') {
        check(current.immichAssetId, 'アルバム登録前に画像IDを保存してください');
        current.status = 'succeeded'; current.completedAt = new Date().toISOString(); current.error = null; photo.shareStatus = 'complete';
      } else {
        current.status = stage === 'retry' ? (current.attempts >= this.maxAttempts() ? 'attention' : 'failed') : stage;
        current.error = String(body.error || '').slice(0, 180);
        current.nextAttemptAt = stage === 'retry' ? Date.now() + Math.min(3600000, 5000 * (2 ** Math.max(0, current.attempts - 1))) : 0;
        photo.shareStatus = current.status === 'attention' ? 'attention' : current.status === 'failed' ? 'retry' : stage;
      }
      if (stage !== 'asset-uploaded') { current.workerLease = null; current.workerLeaseUntil = 0; }
    });
  }
  expireLeases() {
    const expired = Object.values(this.store.data.jobs).filter(job => job.destination === 'immich' && job.status === 'running' && job.routing === 'venue' && job.workerLeaseUntil < Date.now());
    if (!expired.length) return;
    this.store.transaction(d => {
      for (const { id } of expired) {
        const job = d.jobs[id];
        job.status = job.immichAssetId ? (job.attempts >= this.maxAttempts() ? 'attention' : 'failed') : 'uncertain';
        job.error = job.immichAssetId ? '会場ワーカーが停止。アルバム登録を再開できます' : '会場ワーカー停止後の送信結果を確認してください';
        job.workerLease = null; job.workerLeaseUntil = 0;
        if (d.photos[job.photoId]) d.photos[job.photoId].shareStatus = job.status === 'attention' ? 'attention' : job.immichAssetId ? 'retry' : 'uncertain';
      }
    });
  }
  // --- Operator actions (same API shape as Together's /admin/) ----------------
  setPaused(paused) { this.store.transaction(d => { d.settings ||= {}; d.settings.sharingPaused = paused === true; }); }
  resolve(jobId, resolution) {
    const job = this.store.data.jobs[jobId];
    check(job?.destination === 'immich' && ['uncertain','attention'].includes(job.status), '運営確認が必要なジョブではありません', 409);
    if (resolution === 'already-complete') {
      this.store.transaction(d => { const current = d.jobs[jobId]; current.status = 'succeeded'; current.error = null; current.completedAt = new Date().toISOString(); if (d.photos[current.photoId]) d.photos[current.photoId].shareStatus = 'complete'; });
      return;
    }
    check(resolution === 'retry', '解決方法が無効です');
    check(this.integrations.retry(jobId, { resolveUncertain: true }), '共有ジョブを再試行できません', 409);
  }
  operatorImage(photoId) {
    const job = Object.values(this.store.data.jobs).find(item => item.photoId === photoId);
    check(job, '写真が見つかりません', 404);
    const file = this.store.assetPath(job.asset);
    check(fs.existsSync(file), '写真は送信完了後に削除済みです', 404);
    return file;
  }
  async tick() {
    // Never redirect an already-consented queue to a different album.
    for (const job of Object.values(this.store.data.jobs)) {
      if (['pending','failed'].includes(job.status) && job.albumId !== this.env.IMMICH_ALBUM_ID) {
        this.integrations.update(job.id, {status:'attention',photoStatus:'attention',error:'共有先の設定が変更されました。運営の確認が必要です'});
      }
    }
    await this.integrations.tick();
    // Retain queued/failed photos independently of the session TTL, and release
    // private queue copies only after both upload and album registration succeed.
    for (const job of Object.values(this.store.data.jobs)) {
      if (job.status === 'succeeded') fs.rmSync(this.store.assetPath(job.asset), {force:true});
    }
  }
}
module.exports = { AlbumSharing, CONSENT_VERSION, CONSENT_TEXT };
