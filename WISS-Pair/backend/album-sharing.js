const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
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
      ready: this.env.IMMICH_ENABLED === 'true' && this.env.IMMICH_DELIVERY_MODE === 'backend' && this.integrations.configured() };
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
