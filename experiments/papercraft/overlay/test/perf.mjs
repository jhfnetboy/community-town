// Frame rate and CPU: plain WorkAdventure (mode=off) vs. overlay modes. One player, standing still then walking.
import fs from "node:fs"; import { execSync } from "node:child_process";
import { launch, enter, waitOverlay, overlayFrame, sleep } from "./lib.mjs";
const out = [];
for (const mode of ["off", "full", "embedded"]) {
    const b = await launch(); // fresh browser per mode so process CPU numbers are not mixed
    const A = await enter(b, "Perf", `/~/paperoverlay/paper-a.wam#mode=${mode}`);
    if (mode !== "off") await waitOverlay(A.page);
    await sleep(6000);
    const cdp = await A.ctx.newCDPSession(A.page);
    await cdp.send("Performance.enable");
    const metric = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const bcdp = await b.newBrowserCDPSession();
    const procCpu = async () => { // cumulative CPU seconds of every Chromium child process of this browser, by type
        const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo");
        return Object.fromEntries(processInfo.map((p) => [p.type + ":" + p.id, p.cpuTime]));
    };
    await A.page.evaluate(() => { window.__f = 0; const tick = () => { window.__f++; requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
    const scriptFrame = () => A.page.frames().find((f) => f !== A.page.mainFrame());
    const walk = async (on) => { if (!on) return; const f = overlayFrame(A.page) || scriptFrame(); f.evaluate(async () => { for (let i = 0; i < 4; i++) { await WA.player.moveTo(20 * 32 + 16, 10 * 32 + 16); await WA.player.moveTo(3 * 32 + 16, 6 * 32 + 16); } }).catch(() => {}); };
    for (const phase of ["idle", "walking"]) {
        await walk(phase === "walking");
        const SEC = 10;
        const m0 = await metric(), p0 = await procCpu(), f0 = await A.page.evaluate(() => window.__f), o0 = mode === "off" ? 0 : await overlayFrame(A.page).evaluate(() => window.__paper.frames), t0 = Date.now();
        await sleep(SEC * 1000);
        const m1 = await metric(), p1 = await procCpu(), f1 = await A.page.evaluate(() => window.__f), o1 = mode === "off" ? 0 : await overlayFrame(A.page).evaluate(() => window.__paper.frames), dt = (Date.now() - t0) / 1000;
        const cpuByType = {};
        for (const k of Object.keys(p1)) { const type = k.split(":")[0]; cpuByType[type] = (cpuByType[type] || 0) + (p1[k] - (p0[k] || 0)); }
        const row = { mode, phase, pageFps: +((f1 - f0) / dt).toFixed(1), overlayFps: mode === "off" ? null : +((o1 - o0) / dt).toFixed(1),
            mainThreadBusyPct: +(((m1.TaskDuration - m0.TaskDuration) / dt) * 100).toFixed(1), scriptPct: +(((m1.ScriptDuration - m0.ScriptDuration) / dt) * 100).toFixed(1),
            cpuPctOfOneCore: Object.fromEntries(Object.entries(cpuByType).map(([k, v]) => [k, +((v / dt) * 100).toFixed(1)])), jsHeapMB: +(m1.JSHeapUsedSize / 1e6).toFixed(1) };
        row.cpuTotalPct = +Object.values(row.cpuPctOfOneCore).reduce((a, c) => a + c, 0).toFixed(1);
        out.push(row); console.log(JSON.stringify(row));
    }
    await b.close(); await sleep(3000);
}
fs.writeFileSync(new URL("./result-perf.json", import.meta.url), JSON.stringify(out, null, 1));
