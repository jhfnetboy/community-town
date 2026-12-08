// Two-player test: sync, click-to-move, keyboard focus strategies, bubble UI, map exit.
import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, iframeGeom, clickMap, SHOTS, sleep } from "./lib.mjs";
const MODE = process.argv[2] || "full";
const TAG = MODE + "-";
const R = {};
const b = await launch();
const P = (page) => overlayFrame(page);
const st = (page, fn, arg) => P(page).evaluate(fn, arg);
const iframeRect = iframeGeom;
const stats = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return { n: a.length, min: s[0], median: s[Math.floor(s.length / 2)], max: s[s.length - 1], mean: Math.round(a.reduce((x, y) => x + y, 0) / a.length) }; };
const gaps = (ev) => ev.slice(1).map((e, i) => e.t - ev[i].t);

const A = await enter(b, "Alice", `/~/paperoverlay/paper-a.wam#mode=${MODE}&keys=none`);
const ovA = await waitOverlay(A.page);
const Bp = await enter(b, "Bob", `/~/paperoverlay/paper-a.wam#mode=${MODE}&keys=none`);
const ovB = await waitOverlay(Bp.page);
R.overlayReady = { A: ovA.ready, B: ovB.ready, errA: ovA.error, errB: ovB.error };
await sleep(3000);
R.gl = await st(A.page, () => window.__paper.gl);
R.iframeRect = await iframeRect(A.page);
R.waCamera = await st(A.page, () => window.__paper.camera);
R.remotesSeenByB_initial = await st(Bp.page, () => window.__paper.remotes);
R.remotesSeenByA_initial = await st(A.page, () => window.__paper.remotes);
await A.page.screenshot({ path: SHOTS + TAG + "01-A-both-at-start-bubble.png" });
await Bp.page.screenshot({ path: SHOTS + TAG + "01-B-both-at-start-bubble.png" });

// --- UI still reachable above/around the overlay? ---
R.hitTest = await A.page.evaluate(() => {
    const d = (x, y) => { const e = document.elementFromPoint(x, y); return e ? e.tagName + (e.id ? "#" + e.id.slice(0, 20) : "") + (e.getAttribute("data-testid") ? "[" + e.getAttribute("data-testid") + "]" : "") : null; };
    const q = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], reachable: !!top && (top === e || e.contains(top)) }; };
    return { center: d(640, 450), chatBtn: q('#chat-btn, [data-testid="chat-btn"]'), userList: q('#user-list-button, [data-testid="user-list-button"]'), mic: q('#microphone-button, [data-testid="microphone-button"]'), cam: q('#camera-button, [data-testid="camera-button"]'),
        z: [...document.querySelectorAll("#ui-website-container, #main-layout, #game, #cowebsites-container, #chat")].map((e) => e.id + ":z=" + getComputedStyle(e).zIndex + ",pe=" + getComputedStyle(e).pointerEvents) };
});
// chat: entering a bubble auto-opens the proximity chat panel. Make sure it is open, look at how the overlay reflows, close it.
const CLOSE = '#closeChatButton, [data-testid="closeChatButton"]';
const chatOpen = () => A.page.evaluate((c) => !!document.querySelector(c), CLOSE);
R.chatAutoOpened = await chatOpen();
if (!R.chatAutoOpened) { await A.page.click('#chat-btn, [data-testid="chat-btn"]', { timeout: 5000 }).catch(() => {}); await sleep(1500); }
R.iframeRectChatOpen = await iframeRect(A.page);
await A.page.screenshot({ path: SHOTS + TAG + "02-A-chat-open.png" });
await A.page.click(CLOSE, { timeout: 5000 }).catch((e) => (R.chatCloseErr = String(e).slice(0, 100)));
await sleep(1200);
R.iframeRectChatClosed = await iframeRect(A.page);

// --- keyboard BEFORE any click on the overlay (focus still on the WA page) ---
async function keyTest(page, label) {
    const before = await st(page, () => window.__paper.self || window.__paper.selfMesh);
    const active0 = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
    const nk = await st(page, () => window.__paper.keys.length);
    await page.keyboard.down("ArrowRight"); await sleep(600); await page.keyboard.up("ArrowRight"); await sleep(500);
    const after = await st(page, () => window.__paper.self || window.__paper.selfMesh);
    return { label, topActiveElement: active0, overlaySawKeys: (await st(page, () => window.__paper.keys.length)) - nk, dx: Math.round(after.x - before.x), moved: Math.abs(after.x - before.x) > 4 };
}
R.keys = [];
R.keys.push(await keyTest(A.page, "fresh load, overlay never clicked"));

// --- click-to-move on A, observed from B ---
const target = { px: 15 * 32 + 16, py: 7 * 32 + 16 };
await st(A.page, () => { window.__paper.selfEvents.length = 0; });
await st(Bp.page, () => { window.__paper.remoteEvents.length = 0; });
const samples = [];
const click = await clickMap(A.page, target.px, target.py);
const tEnd = Date.now() + 5000;
while (Date.now() < tEnd) {
    const [a, bb] = await Promise.all([st(A.page, () => ({ self: window.__paper.self, mesh: window.__paper.selfMesh })), st(Bp.page, () => Object.values(window.__paper.remotes)[0])]);
    samples.push({ t: Date.now(), ax: a.self && a.self.x, ay: a.self && a.self.y, bTargetX: bb && bb.x, bMeshX: bb && Math.round(bb.meshX), bMoving: bb && bb.moving, bDir: bb && bb.dir });
    if (samples.length === 8) { await A.page.screenshot({ path: SHOTS + TAG + "03-A-walking-after-click.png" }); await Bp.page.screenshot({ path: SHOTS + TAG + "03-B-sees-A-walking.png" }); }
    await sleep(100);
}
const aEv = await st(A.page, () => window.__paper.selfEvents);
const bEv = await st(Bp.page, () => window.__paper.remoteEvents);
const aClick = await st(A.page, () => window.__paper.clicks.at(-1));
R.clickMove = {
    target, clickClient: click.client, moveToResult: aClick && aClick.result, walkMs: aClick && aClick.tDone - aClick.t,
    clickToFirstSelfEventMs: aEv.length ? aEv[0].t - click.t : null,
    selfEventCount: aEv.length, selfEventGapMs: stats(gaps(aEv.filter((e) => e.moving))),
    selfFinal: aEv.at(-1), directionsSeen: [...new Set(aEv.map((e) => e.direction))],
    waCameraEventGapMs: stats(gaps((await st(A.page, () => window.__paper.cameraEvents)).filter((t) => t >= click.t && t <= click.t + 1500).map((t) => ({ t })))),
    remoteEventCount: bEv.length, remoteEventGapMs: stats(gaps(bEv)),
    firstSelfMoveToFirstRemoteEventMs: aEv.length && bEv.length ? bEv[0].t - aEv[0].t : null,
    lastSelfToLastRemoteMs: aEv.length && bEv.length ? bEv.at(-1).t - aEv.at(-1).t : null,
    remoteFinal: bEv.at(-1), remoteDirsDerived: [...new Set(samples.map((s) => s.bDir).filter(Boolean))],
    bMeshLagPxMax: Math.max(...samples.filter((s) => s.bTargetX != null).map((s) => Math.abs(s.bTargetX - s.bMeshX))),
    samples: samples.filter((_, i) => i % 4 === 0).slice(0, 12),
};
await A.page.screenshot({ path: SHOTS + TAG + "04-A-arrived.png" });
await Bp.page.screenshot({ path: SHOTS + TAG + "04-B-sees-A-arrived.png" });

// --- keyboard AFTER clicking the overlay, per strategy ---
R.keys.push({ ...(await keyTest(A.page, "after overlay click, keys=none")), focusErr: await st(A.page, () => window.__paper.focusError || null) });
for (const k of ["prevent", "focus", "dispatch"]) {
    await A.page.goto("about:blank");
    await A.page.goto(`https://often-priced-then-monster.trycloudflare.com/~/paperoverlay/paper-a.wam#mode=${MODE}&keys=${k}`);
    await sleep(8000);
    const ov = await waitOverlay(A.page);
    if (!ov.ready) { R.keys.push({ label: k, error: ov.error }); continue; }
    await clickMap(A.page, 10 * 32 + 16, 8 * 32 + 16); await sleep(1500);
    R.keys.push({ ...(await keyTest(A.page, `after overlay click, keys=${k}`)), focusErr: await st(A.page, () => window.__paper.focusError || window.__paper.dispatchError || null) });
}

// --- exit to the other map ---
const oldFrame = P(A.page);
const tExit = Date.now();
st(A.page, () => { window.WA.player.moveTo(20 * 32 + 16, 1 * 32 + 16); }).catch(() => {}); // walk onto the exit tiles
let detachedAt = null, newReadyAt = null;
while (Date.now() - tExit < 30000) {
    if (!detachedAt && oldFrame.isDetached()) detachedAt = Date.now();
    const f = P(A.page);
    if (detachedAt && f && f !== oldFrame) { const ok = await f.evaluate(() => window.__paper && window.__paper.ready).catch(() => false); if (ok) { newReadyAt = Date.now(); break; } }
    await sleep(100);
}
await sleep(1500);
R.exit = { url: A.page.url(), oldOverlayDetachedAfterMs: detachedAt && detachedAt - tExit, newOverlayReadyAfterMs: newReadyAt && newReadyAt - tExit, gapWithoutOverlayMs: detachedAt && newReadyAt && newReadyAt - detachedAt,
    selfInNewMap: newReadyAt ? await st(A.page, () => window.__paper.selfMesh) : null, bStillSeesA: await st(Bp.page, () => Object.keys(window.__paper.remotes).length) };
await A.page.screenshot({ path: SHOTS + TAG + "05-A-after-exit-paper-b.png" });
R.logsA = A.logs.filter((l) => /error|Refused|blocked/i.test(l)).slice(0, 10);
fs.writeFileSync(new URL(`../test/result-main-${MODE}.json`, import.meta.url), JSON.stringify(R, null, 1));
console.log(JSON.stringify(R, null, 1));
await b.close();
