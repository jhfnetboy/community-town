// Two players on the live island: mutual figures, bubble UI above the overlay, click-to-walk, arrow keys,
// collisions with a house and the sea. Usage: node main.mjs [extra hash, e.g. "&names=show"]
import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, iframeGeom, clickMap, SHOTS, sleep } from "./lib.mjs";
const EXTRA = process.argv[2] || "";
const MAP = `/~/paperlive/island.wam#keys=prevent${EXTRA}`;
const LAYOUT = JSON.parse(fs.readFileSync(new URL("../dist/island/LAYOUT.json", import.meta.url)));
const walkable = (px, py) => { const c = Math.floor(px / 32), r = Math.floor(py / 32); return LAYOUT.walkable.rows[r]?.[c] === "1"; };
const R = { map: MAP };
const b = await launch();
const st = (page, fn, arg) => overlayFrame(page).evaluate(fn, arg);
const self = (page) => st(page, () => window.__paper.self || window.__paper.selfMesh);

const A = await enter(b, "Alice", MAP);
const ovA = await waitOverlay(A.page);
const B = await enter(b, "Bob", MAP);
const ovB = await waitOverlay(B.page);
R.ready = { A: ovA.ready, B: ovB.ready, errA: ovA.error, errB: ovB.error };
await sleep(5000);
R.namesHidden = await st(A.page, () => window.__paper.namesHidden);
R.remotesSeen = { byA: await st(A.page, () => window.__paper.remotes), byB: await st(B.page, () => window.__paper.remotes) };
await A.page.screenshot({ path: SHOTS + "01-A-bubble-at-start.png" });
await B.page.screenshot({ path: SHOTS + "01-B-bubble-at-start.png" });

// ---- the bubble's tiles: above the overlay? clickable? ----
async function bubbleUi(page, other) {
    return page.evaluate((other) => {
        const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const tiles = [...document.querySelectorAll("*")].filter((e) => vis(e) && e.children.length <= 3 && /^(You|你)$/.test((e.textContent || "").trim())).slice(0, 1);
        const otherEls = [...document.querySelectorAll("*")].filter((e) => vis(e) && (e.textContent || "").trim() === other && e.getBoundingClientRect().top < 300);
        const at = (e) => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { rect: [r.x, r.y, r.width, r.height].map(Math.round), top: top ? top.tagName + (top.id ? "#" + top.id.slice(0, 16) : "") : null, aboveOverlay: !!top && top.tagName !== "IFRAME" }; };
        return { you: tiles.map(at), other: otherEls.slice(0, 2).map(at) };
    }, other);
}
R.bubbleA = await bubbleUi(A.page, "Bob");
// click the other participant's name on the tile (a menu, nothing to do with camera / microphone)
const clickName = await A.page.evaluate(() => {
    const el = [...document.querySelectorAll("button, [role=button], span, p, div")].find((e) => (e.textContent || "").trim() === "Bob" && e.getBoundingClientRect().top < 300 && e.getBoundingClientRect().width > 0);
    if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
if (clickName) {
    const before = await A.page.evaluate(() => document.body.innerText.length);
    await A.page.mouse.click(clickName.x, clickName.y); await sleep(800);
    R.bubbleClick = { at: clickName, bodyTextGrew: (await A.page.evaluate(() => document.body.innerText.length)) - before };
    await A.page.screenshot({ path: SHOTS + "02-A-bubble-tile-clicked.png" });
    await A.page.keyboard.press("Escape"); await sleep(500);
} else R.bubbleClick = "no name element found";

// ---- click-to-walk on A, watched from B ----
const target = { px: 26 * 32 + 16, py: 16 * 32 + 16 };
await st(A.page, () => { window.__paper.selfEvents.length = 0; });
await st(B.page, () => { window.__paper.remoteEvents.length = 0; });
const click = await clickMap(A.page, target.px, target.py);
const samples = [];
for (let i = 0; i < 40; i++) {
    const [a, bb] = await Promise.all([self(A.page), st(B.page, () => Object.values(window.__paper.remotes)[0])]);
    samples.push({ t: Date.now() - click.t, ax: a && a.x, bTarget: bb && Math.round(bb.x), bMesh: bb && Math.round(bb.meshX), bMoving: bb && bb.moving });
    if (i === 6) { await A.page.screenshot({ path: SHOTS + "03-A-walking-after-click.png" }); await B.page.screenshot({ path: SHOTS + "03-B-sees-A-walking.png" }); }
    await sleep(100);
}
const lastClick = await st(A.page, () => window.__paper.clicks.at(-1));
R.clickWalk = { target, clicked: lastClick && { px: lastClick.px, py: lastClick.py }, result: lastClick && lastClick.result, walkMs: lastClick && lastClick.tDone - lastClick.t,
    bSawMoving: samples.some((s) => s.bMoving), bMaxLagPx: Math.max(...samples.filter((s) => s.bTarget != null).map((s) => Math.abs(s.bTarget - s.bMesh))), samples: samples.filter((_, i) => i % 5 === 0) };
await A.page.screenshot({ path: SHOTS + "04-A-arrived.png" });
await B.page.screenshot({ path: SHOTS + "04-B-sees-A-arrived.png" });

// ---- arrow keys right after clicking the overlay (keys=prevent keeps the focus on the WA page) ----
async function hold(page, key, ms) { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); await sleep(600); }
{
    const p0 = await self(A.page);
    await hold(A.page, "ArrowDown", 700);
    const p1 = await self(A.page);
    R.arrowKeys = { from: p0 && [p0.x, p0.y], to: p1 && [p1.x, p1.y], dy: p1 && p0 && p1.y - p0.y, topActive: await A.page.evaluate(() => document.activeElement.tagName) };
}

// ---- collisions: walk next to a house / the shore, then push into it with the arrow keys ----
async function pushInto(name, cell, key, ms = 1600) {
    await st(A.page, ([x, y]) => window.WA.player.moveTo(x, y), [cell[0] * 32 + 16, cell[1] * 32 + 16]);
    await sleep(500);
    const p0 = await self(A.page);
    await st(A.page, () => { window.__paper.selfEvents.length = 0; });
    await hold(A.page, key, ms);
    const p1 = await self(A.page);
    const ev = await st(A.page, () => window.__paper.selfEvents.map((e) => [e.x, e.y]));
    const inBlocked = ev.filter(([x, y]) => !walkable(x, y));
    await A.page.screenshot({ path: SHOTS + `05-A-${name}.png` });
    return { start: cell, key, from: p0 && [p0.x, p0.y], to: p1 && [p1.x, p1.y], toCell: p1 && [Math.floor(p1.x / 32), Math.floor(p1.y / 32)], events: ev.length, eventsInBlockedCells: inBlocked.length, sampleBlocked: inBlocked.slice(0, 3) };
}
R.collisions = {
    house: await pushInto("push-into-coral-house", [12, 20], "ArrowLeft"),   // coral house occupies cols 8..11 on row 20
    sea: await pushInto("push-into-sea", [6, 17], "ArrowLeft"),              // row 17: col 5 is water
    seaSouth: await pushInto("push-into-sea-south", [17, 25], "ArrowDown"),  // row 26 col 17 is water
};

// ---- B walks over to A: a new bubble forms, seen from both ----
const pa = await self(A.page);
await st(B.page, ([x, y]) => window.WA.player.moveTo(x + 24, y), [pa.x, pa.y]);
await sleep(4000);
R.bubbleAgain = { A: await bubbleUi(A.page, "Bob"), B: await bubbleUi(B.page, "Alice"), remoteSeenByA: await st(A.page, () => window.__paper.remotes) };
await A.page.screenshot({ path: SHOTS + "06-A-bubble-again.png" });
await B.page.screenshot({ path: SHOTS + "06-B-bubble-again.png" });
R.logsA = A.logs.filter((l) => /error|Refused|blocked/i.test(l) && !/entities\.json|microphone|Autofocus|WOKA/i.test(l)).slice(0, 10);
fs.writeFileSync(new URL("./result-main.json", import.meta.url), JSON.stringify(R, null, 1));
console.log(JSON.stringify(R, null, 1));
await b.close();
