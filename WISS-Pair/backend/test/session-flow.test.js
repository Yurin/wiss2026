const assert = require("node:assert/strict");
const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const { spawn, execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { WebSocket } = require("ws");

const os = require("node:os");
const backendDir = path.resolve(__dirname, "..");

function availablePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => reject(new Error(`WebSocket open timeout: ${url}`)), 5000);
    socket.once("open", () => {
      clearTimeout(timeout);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

function waitForMessage(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("WebSocket message timeout"));
    }, 5000);
    const onMessage = (data, isBinary) => {
      let value = data;
      if (!isBinary) {
        try {
          value = JSON.parse(data.toString());
        } catch {
          value = data.toString();
        }
      }
      if (predicate(value, isBinary)) {
        cleanup();
        resolve(value);
      }
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("message", onMessage);
    };
    socket.on("message", onMessage);
  });
}

async function waitForServer(baseUrl) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // The child process may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Backend did not become ready");
}

async function run() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wiss-pair-test-"));
  const python = process.env.WISS_PYTHON || process.env.PYTHON || path.join(backendDir, ".venv/bin/python");
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;
  const sessionId = `flow-${randomUUID()}`;
  const server = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: { ...process.env, WISS_PYTHON: python, WISS_DATA_DIR: dataRoot, IMMICH_ENABLED: "false", IMMICH_DELIVERY_MODE: "hold", IMMICH_ALBUM_ID: "11111111-1111-4111-8111-111111111111", IMMICH_API_KEY: "test-only", HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverError = "";
  server.stderr.on("data", (chunk) => { serverError += chunk.toString(); });

  const referenceGuideId = `reference-test-${randomUUID()}`;
  const referenceJson = path.join(dataRoot, "reference_guides", `${referenceGuideId}.json`);
  const referenceJpg = referenceJson.replace(/\.json$/, ".jpg");
  const referenceDir = path.join(dataRoot, "uploads", sessionId, "references");
  const sockets = [];
  try {
    await waitForServer(baseUrl);
    const policy = await (await fetch(`${baseUrl}/api/album-sharing?sessionId=${sessionId}`)).json();
    assert.equal(policy.consent, null);
    assert.equal(policy.ready, false);
    assert.equal(Object.hasOwn(policy, "apiKey"), false);
    const consent = await fetch(`${baseUrl}/api/session/${sessionId}/album-consent`, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({agreed:true,version:policy.version})});
    assert.equal(consent.status,200);
    const chosen = await (await fetch(`${baseUrl}/api/album-sharing?sessionId=${sessionId}`)).json();
    assert.equal(chosen.consent,true);
    for (const route of ["/api/experiments/sessions", "/api/flow/start", "/api/research/plans/validation"]) {
      assert.equal((await fetch(baseUrl + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 404);
    }
    const page = await (await fetch(baseUrl)).text();
    assert.ok(page.includes('id="captureBtn"'));
    assert.ok(!page.includes("participant-flow.js"));

    fs.mkdirSync(referenceDir, { recursive: true });
    execFileSync(python, ["-c", "from PIL import Image; import sys; Image.new('RGB',(60,80),(30,90,150)).save(sys.argv[1])", path.join(referenceDir, "source.png")]);
    fs.writeFileSync(referenceJson, JSON.stringify({referencePhotoId:"source.png", cropRect:{x:0.25,y:0.25,width:0.5,height:0.5}}));
    const referenceUrl = `${baseUrl}/api/guides/${referenceGuideId}/reference?sessionId=${sessionId}`;
    const firstReference = await fetch(referenceUrl);
    assert.equal(firstReference.status, 200, await firstReference.clone().text());
    assert.match(firstReference.headers.get("content-type"), /image\/jpeg/);
    const originalBytes = Buffer.from(await firstReference.arrayBuffer());
    execFileSync(python, ["-c", "from PIL import Image; import sys; assert Image.open(sys.argv[1]).size == (900,1200)", referenceJpg]);
    fs.unlinkSync(path.join(referenceDir, "source.png"));
    const cachedReference = await fetch(referenceUrl);
    assert.deepEqual(Buffer.from(await cachedReference.arrayBuffer()), originalBytes);
    assert.equal((await fetch(`${baseUrl}/api/guides/missing-${referenceGuideId}/reference`)).status, 404);

    const watcher = await openSocket(`${wsBaseUrl}/ws/session?sessionId=${sessionId}`);
    const receiver = await openSocket(`${wsBaseUrl}/ws/video?sessionId=${sessionId}&role=receiver`);
    const presence = waitForMessage(receiver, value => value?.type === "photographer-state" && value.joined && !value.streaming);
    const photographer = await openSocket(`${wsBaseUrl}/ws/session?sessionId=${sessionId}&role=photographer`);
    sockets.push(photographer);
    const captureEvent = waitForMessage(receiver, value => value?.type === "photo-captured");
    photographer.send(JSON.stringify({ type: "photo-captured", captureId: "test-capture-1" }));
    const captured = await captureEvent;
    assert.equal(captured.captureId, "test-capture-1");
    assert.equal(captured.sessionId, sessionId);
    let extraCaptures = 0;
    const countCaptures = data => { try { if (JSON.parse(data.toString()).type === "photo-captured") extraCaptures++; } catch {} };
    receiver.on("message", countCaptures);
    photographer.send(JSON.stringify({ type: "photo-captured", captureId: "test-capture-1" }));
    watcher.send(JSON.stringify({ type: "photo-captured", captureId: "not-a-photographer" }));
    await new Promise(resolve => setTimeout(resolve, 100));
    receiver.off("message", countCaptures);
    assert.equal(extraCaptures, 0, "duplicate and non-photographer capture events must not relay");

    await presence;
    const streaming = waitForMessage(receiver, value => value?.type === "photographer-state" && value.streaming);
    const sender = await openSocket(`${wsBaseUrl}/ws/video?sessionId=${sessionId}&role=sender`);
    sockets.push(watcher, receiver, sender);
    await streaming;

    const frame = Buffer.from("same-session-video-frame");
    const receivedFrame = waitForMessage(
      receiver,
      (value, isBinary) => isBinary && Buffer.compare(value, frame) === 0
    );
    sender.send(frame);
    await receivedFrame;

    const guideUpdated = waitForMessage(
      watcher,
      (value) => value?.type === "guide-updated" && value.sessionId === sessionId
    );
    const guideForm = new FormData();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    guideForm.append("guide", new Blob([png], { type: "image/png" }), "guide.png");
    const guideResponse = await fetch(`${baseUrl}/api/session/${sessionId}/guide`, {
      method: "POST",
      body: guideForm,
    });
    assert.equal(guideResponse.ok, true, await guideResponse.text());
    await guideUpdated;

    const draft = new FormData();
    draft.append("clientId", "draft-test");
    draft.append("draft", new Blob([png], { type: "image/png" }), "photo.png");
    const draftResponse = await fetch(`${baseUrl}/api/sessions/${sessionId}/draft-photos`, {method: "POST", body: draft});
    assert.equal(draftResponse.status, 200);
    const savedDraft = await draftResponse.json();
    const promote = await fetch(`${baseUrl}/api/sessions/${sessionId}/photos/share`, {method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({photoIds: [savedDraft.photo.photoId]})});
    assert.equal(promote.status, 200, await promote.clone().text());
    const photos = await promote.json();
    assert.equal((await fetch(baseUrl + photos.files[0].url)).status, 200);
    assert.equal(fs.existsSync(path.join(dataRoot,"uploads",sessionId,"experiment")), false);

    const sessionEnded = waitForMessage(
      watcher,
      (value) => value?.type === "session-ended" && value.sessionId === sessionId
    );
    const endResponse = await fetch(`${baseUrl}/api/session/${sessionId}/end`, { method: "POST" });
    assert.equal(endResponse.ok, true, await endResponse.text());
    const ended = await sessionEnded;
    assert.equal(ended.deliveryStatus, "sending");
    for (const status of ["failed", "sending", "complete"]) {
      const event = waitForMessage(watcher, value => value?.type === "photo-delivery" && value.deliveryStatus === status);
      const response = await fetch(`${baseUrl}/api/session/${sessionId}/delivery`, { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({status}) });
      assert.equal(response.status, 200);
      await event;
    }
    const duplicate = await fetch(`${baseUrl}/api/session/${sessionId}/delivery`, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({status:"failed"})});
    assert.equal((await duplicate.json()).deliveryStatus, "complete");

    const reconnectedWatcher = new WebSocket(`${wsBaseUrl}/ws/session?sessionId=${sessionId}`);
    sockets.push(reconnectedWatcher);
    const replayedEnd = waitForMessage(
      reconnectedWatcher,
      (value) => value?.type === "session-ended" && value.sessionId === sessionId
    );
    await new Promise((resolve, reject) => {
      reconnectedWatcher.once("open", resolve);
      reconnectedWatcher.once("error", reject);
    });
    assert.equal((await replayedEnd).deliveryStatus, "complete");

    let queued = false;
    for (let attempt = 0; attempt < 70; attempt++) {
      const state = JSON.parse(fs.readFileSync(path.join(dataRoot,"album-sharing/state.json")));
      if (Object.keys(state.jobs).length) { queued = true; break; }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(queued,true,"ended, consented photos are automatically queued while destination is on hold");
    console.log("session flow passed: video relay, guide update, end notification, reconnect replay");
  } finally {
    fs.rmSync(referenceJson, { force: true });
    fs.rmSync(referenceJpg, { force: true });
    sockets.forEach((socket) => socket.close());
    try {
      await fetch(`${baseUrl}/api/session/${sessionId}`, { method: "DELETE" });
    } catch {
      // The server may already have exited after a failed assertion.
    }
    if (server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((resolve) => server.once("exit", resolve));
    }
    fs.rmSync(dataRoot, {recursive:true,force:true});
    if (serverError) process.stderr.write(serverError);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
