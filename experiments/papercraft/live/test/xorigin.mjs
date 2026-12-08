// Cross-origin cases. Usage: node xorigin.mjs <tunnelHost> <localPort>
//  X1  map + script.js + overlay all on the tunnel host (https, ACAO *)          /_/global/<tunnel>/island.tmj
//  X2  map + script on the tunnel host, overlay.html from the play origin        ... #ov=https://<play>/map-storage/paperlive/overlay.html
//  X3  map on map-storage, overlay from http://localhost:<port> (the old failure) /~/paperlive/island.wam#ov=http://localhost:<port>/overlay.html
//  X4  same as X3 with http://127.0.0.1
import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, clickMap, SHOTS, sleep, BASE } from "./lib.mjs";
const [TUN, PORT] = process.argv.slice(2);
const host = new URL(BASE).host;
const CASES = [
    ["X1-all-on-tunnel", `/_/global/${TUN}/island.tmj#keys=prevent`],
    ["X2-overlay-from-play-origin", `/_/global/${TUN}/island.tmj#keys=prevent&ov=${encodeURIComponent(`https://${host}/map-storage/paperlive/overlay.html`)}`],
    ["X3-overlay-http-localhost", `/~/paperlive/island.wam#keys=prevent&ov=${encodeURIComponent(`http://localhost:${PORT}/overlay.html`)}`],
    ["X4-overlay-http-127", `/~/paperlive/island.wam#keys=prevent&ov=${encodeURIComponent(`http://127.0.0.1:${PORT}/overlay.html`)}`],
];
const only = process.argv[4];
const out = [];
const b = await launch();
for (const [name, path] of CASES) {
    if (only && !new RegExp(only).test(name)) continue;
    const A = await enter(b, "Xo", path);
    const failed = []; const row0 = {};
    A.page.on("requestfailed", (r) => failed.push(r.url().slice(0, 120) + " -> " + (r.failure() && r.failure().errorText)));
    const all = [];
    A.page.on("console", (m) => { const t = m.text(); if (/overlay|paper|Mixed|Local Network|private network|blocked|Refused|CORS|iframe/i.test(t)) all.push(t.slice(0, 220)); });
    let ov = await waitOverlay(A.page, 45000);
    // a /_/global/<host> map is another "world": its first-visit tutorial is not marked done yet. Mark it, reload.
    if (ov.ready && await A.page.getByText("Skip tutorial").isVisible().catch(() => false)) {
        await overlayFrame(A.page).evaluate(async () => { await window.WA.player.state.saveVariable("tutorialDone", true, { persist: true, scope: "world" }); });
        await sleep(500); await A.page.reload({ waitUntil: "domcontentloaded" }); await sleep(3000);
        for (let i = 0; i < 20; i++) { await (await import("./lib.mjs")).clickAllowed(A.page).catch(() => {}); await sleep(500); }
        ov = await waitOverlay(A.page, 45000); row0.tutorialMarkedAndReloaded = true;
    }
    const iframeInfo = await A.page.evaluate(() => [...document.querySelectorAll("iframe")].filter((f) => /overlay\.html/.test(f.src)).map((f) => ({ src: f.src.slice(0, 140), sandbox: f.getAttribute("sandbox"), allow: f.getAttribute("allow") })));
    const frames = A.page.frames().map((f) => f.url().slice(0, 100)).filter((u) => u && u !== "about:blank");
    const row = { ...row0, name, path: path.slice(0, 160), ready: ov.ready, error: ov.error, iframeInfo, frames, mapUrl: A.page.url().slice(0, 140) };
    if (ov.ready) {
        const f = overlayFrame(A.page);
        row.overlayOrigin = new URL(f.url()).origin;
        row.namesHidden = await f.evaluate(() => window.__paper.namesHidden);
        await sleep(4000);
        const ck = await clickMap(A.page, 24 * 32 + 16, 17 * 32 + 16); await sleep(1800);
        row.click = { client: ck.client, topElement: await A.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e && e.tagName; }, [ck.client.x, ck.client.y]),
            recorded: await f.evaluate(() => window.__paper.clicks.map((c) => ({ px: c.px, py: c.py, result: c.result }))) };
        const x0 = (await f.evaluate(() => window.__paper.self || window.__paper.selfMesh)).x;
        await A.page.keyboard.down("ArrowLeft"); await sleep(600); await A.page.keyboard.up("ArrowLeft"); await sleep(500);
        row.arrowDx = (await f.evaluate(() => window.__paper.self || window.__paper.selfMesh)).x - x0;
        row.nameTagsVisibleInWA = await A.page.evaluate(() => [...document.querySelectorAll(".username-display")].filter((e) => e.getBoundingClientRect().width > 0).length);
    }
    row.requestFailed = failed.slice(0, 8);
    row.console = all.filter((t) => !/Autofocus/.test(t)).slice(0, 10);
    await A.page.screenshot({ path: SHOTS + `09-${name}.png` });
    out.push(row); console.log(JSON.stringify(row, null, 1));
    await A.ctx.close(); await sleep(2500);
}
fs.writeFileSync(new URL(`./result-xorigin${only ? "-" + only.replace(/\W/g, "") : ""}.json`, import.meta.url), JSON.stringify(out, null, 1));
await b.close();
