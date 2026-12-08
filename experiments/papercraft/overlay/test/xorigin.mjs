// Cross-origin overlay: overlay.html served from http://localhost:<port> while WorkAdventure runs on the tunnel origin.
// Checks that the WA API still works from the overlay and which keyboard strategies survive without same-origin access.
import http from "node:http"; import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, clickMap, sleep, BASE } from "./lib.mjs";
const html = fs.readFileSync(new URL("../dist/overlay.html", import.meta.url));
const srv = http.createServer((q, s) => { s.writeHead(200, { "content-type": "text/html" }); s.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const port = srv.address().port;
const b = await launch();
const out = [];
for (const mode of ["full", "embedded"]) for (const k of ["prevent", "focus", "dispatch"]) {
    const A = await enter(b, "Xo", `/~/paperoverlay/paper-a.wam#mode=${mode}&keys=${k}&xo=${port}`);
    const ov = await waitOverlay(A.page);
    const row = { mode, keys: k, overlayOrigin: ov.frame && new URL(ov.frame.url()).origin, ready: ov.ready, error: ov.error };
    if (ov.ready) {
        const f = overlayFrame(A.page);
        await clickMap(A.page, 11 * 32 + 16, 8 * 32 + 16); await sleep(1500);
        const c = await f.evaluate(() => window.__paper.clicks.at(-1));
        row.clickMoveTo = c && c.result;
        const x0 = (await f.evaluate(() => window.__paper.self)).x;
        row.topActive = await A.page.evaluate(() => document.activeElement.tagName);
        await A.page.keyboard.down("ArrowRight"); await sleep(600); await A.page.keyboard.up("ArrowRight"); await sleep(400);
        row.keyboardDx = (await f.evaluate(() => window.__paper.self)).x - x0;
        row.err = await f.evaluate(() => window.__paper.focusError || window.__paper.dispatchError || null);
    }
    out.push(row); console.log(JSON.stringify(row));
    await A.ctx.close(); await sleep(2500);
}
fs.writeFileSync(new URL("./result-xorigin.json", import.meta.url), JSON.stringify(out, null, 1));
await b.close(); srv.close();
