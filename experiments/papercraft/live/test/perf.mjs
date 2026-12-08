// Frame rate and CPU: plain WorkAdventure (mode=off) vs. the live island overlay with several render settings.
// Same method as ../../overlay/test/perf.mjs: one player, 10 s standing, 10 s walking; fresh browser per config.
import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, sleep } from "./lib.mjs";
const VIEW = process.argv[2] === "1080" ? { width: 1920, height: 1080 } : { width: 1280, height: 800 };
const CONFIGS = (process.argv[3] || "mode=off|default|pr=0.75|shadow=0&blur=0|pr=0.6&shadow=0&blur=0").split("|");
const out = [];
for (const cfg of CONFIGS) {
    const off = cfg === "mode=off";
    const b = await launch();
    const A = await enter(b, "Perf", `/~/paperlive/island.wam#${cfg === "default" ? "" : cfg}`, { viewport: VIEW });
    let knobs = null;
    if (!off) { const ov = await waitOverlay(A.page); if (!ov.ready) { console.log("overlay not ready", cfg, ov.error); } knobs = await overlayFrame(A.page).evaluate(() => window.__paper.knobs); }
    await sleep(8000);
    const cdp = await A.ctx.newCDPSession(A.page);
    await cdp.send("Performance.enable");
    const THROTTLE = Number(process.argv[4] || 1);
    if (THROTTLE > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE }); // main thread of the page only (the overlay iframe is same-process)
    const metric = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const bcdp = await b.newBrowserCDPSession();
    const procCpu = async () => { const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo"); return Object.fromEntries(processInfo.map((p) => [p.type + ":" + p.id, p.cpuTime])); };
    await A.page.evaluate(() => { window.__f = 0; const tick = () => { window.__f++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
    const anyFrame = () => overlayFrame(A.page) || A.page.frames().find((f) => f !== A.page.mainFrame() && /srcdoc|about/.test(f.url()));
    const walk = async () => {
        for (const f of A.page.frames()) {
            const ok = await f.evaluate(() => { if (!window.WA) return false; (async () => { for (let i = 0; i < 6; i++) { await WA.player.moveTo(28 * 32 + 16, 16 * 32 + 16); await WA.player.moveTo(13 * 32 + 16, 15 * 32 + 16); } })(); return true; }).catch(() => false);
            if (ok) return true;
        }
        return false;
    };
    for (const phase of ["idle", "walking"]) {
        if (phase === "walking") { await walk(); await sleep(500); }
        const SEC = 10;
        const oFrames = async () => (off ? 0 : await overlayFrame(A.page).evaluate(() => window.__paper.frames));
        const m0 = await metric(), p0 = await procCpu(), f0 = await A.page.evaluate(() => window.__f), o0 = await oFrames(), t0 = Date.now();
        await sleep(SEC * 1000);
        const m1 = await metric(), p1 = await procCpu(), f1 = await A.page.evaluate(() => window.__f), o1 = await oFrames(), dt = (Date.now() - t0) / 1000;
        const byType = {};
        for (const k of Object.keys(p1)) { const t = k.split(":")[0]; byType[t] = (byType[t] || 0) + (p1[k] - (p0[k] || 0)); }
        const cpu = Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, +((v / dt) * 100).toFixed(1)]));
        const row = { cfg, throttle: THROTTLE, view: VIEW.width + "x" + VIEW.height, phase, knobs, pageFps: +((f1 - f0) / dt).toFixed(1), overlayFps: off ? null : +((o1 - o0) / dt).toFixed(1),
            mainThreadBusyPct: +(((m1.TaskDuration - m0.TaskDuration) / dt) * 100).toFixed(1), rendererPct: cpu.renderer, gpuPct: cpu.GPU,
            cpuTotalPct: +Object.values(cpu).reduce((a, c) => a + c, 0).toFixed(1), jsHeapMB: +(m1.JSHeapUsedSize / 1e6).toFixed(1) };
        out.push(row); console.log(JSON.stringify(row));
    }
    await b.close(); await sleep(3000);
}
fs.writeFileSync(new URL(`./result-perf-${VIEW.width}${process.argv[4] ? "-x" + process.argv[4] : ""}.json`, import.meta.url), JSON.stringify(out, null, 1));
