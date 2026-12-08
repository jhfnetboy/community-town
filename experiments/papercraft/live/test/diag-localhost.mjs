// Why does an overlay served from http://localhost (inside the https play page) never load?
// Runs the X3 case with CDP network logging, then again with Chrome's Local Network Access checks switched off.
import { chromium } from "playwright";
import { enter, waitOverlay, sleep } from "./lib.mjs";
const PORT = process.argv[2] || 8941;
const PATH = `/~/paperlive/island.wam#keys=prevent&ov=${encodeURIComponent(`http://localhost:${PORT}/overlay.html`)}`;
const out = {};
for (const [label, extra] of [["default", []], ["LNA-off", ["--disable-features=LocalNetworkAccessChecks"]]]) {
    const b = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", ...extra] });
    const A = await enter(b, "Diag", PATH);
    const cdp = await A.ctx.newCDPSession(A.page);
    const net = [];
    await cdp.send("Network.enable");
    await cdp.send("Audits.enable").catch(() => {});
    const issues = [];
    cdp.on("Audits.issueAdded", (e) => issues.push(JSON.stringify(e.issue).slice(0, 400)));
    cdp.on("Network.loadingFailed", (e) => net.push({ ev: "loadingFailed", type: e.type, err: e.errorText, blocked: e.blockedReason, cors: e.corsErrorStatus }));
    cdp.on("Network.requestWillBeSent", (e) => { if (/localhost|127\.0\.0\.1/.test(e.request.url)) net.push({ ev: "request", url: e.request.url.slice(0, 80), type: e.type }); });
    const cons = [];
    A.page.on("console", (m) => cons.push(m.text().slice(0, 200)));
    // re-create the iframe after the listeners are on: reload the page
    await A.page.reload({ waitUntil: "domcontentloaded" });
    const ov = await waitOverlay(A.page, 40000);
    const frames = A.page.frames().map((f) => f.url().slice(0, 90)).filter((u) => /localhost|chrome-error/.test(u));
    out[label] = { ready: ov.ready, error: ov.error, frames, net: net.slice(0, 8), issues: issues.slice(0, 4), console: cons.filter((t) => /local|network|blocked|denied|permission|insecure|mixed/i.test(t)).slice(0, 6) };
    console.log(label, JSON.stringify(out[label], null, 1));
    await b.close();
}
