import { chromium } from "playwright";
export const BASE = "https://often-priced-then-monster.trycloudflare.com";
export const SHOTS = new URL("../shots/", import.meta.url).pathname;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch() {
    // Headless Chromium, GPU via ANGLE/Metal (so WebGL is hardware accelerated, not SwiftShader).
    // HOST_RULES: e.g. "MAP x.trycloudflare.com 104.16.230.132" when the local resolver negatively cached a fresh tunnel name
    const extra = process.env.HOST_RULES ? ["--host-resolver-rules=" + process.env.HOST_RULES] : [];
    return chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", ...extra] });
}

// Only clicks buttons whose text is exactly one of the allowed labels. Never touches camera/mic/screen-share buttons.
const ALLOWED = ["Save", "Continue", "Next", "Got it", "Skip"];
export async function clickAllowed(page) {
    return page.evaluate((allowed) => {
        const out = [];
        for (const b of document.querySelectorAll("button, [role=button]")) {
            const t = (b.textContent || "").trim();
            const r = b.getBoundingClientRect();
            if (allowed.includes(t) && r.width > 0 && r.height > 0 && !b.disabled) { b.click(); out.push(t); break; }
        }
        return out;
    }, ALLOWED);
}

export async function enter(browser, name, mapPath, opts = {}) {
    const { viewport = { width: 1280, height: 800 }, log = false } = opts;
    const ctx = await browser.newContext({ viewport, permissions: [], storageState: opts.raw ? undefined : await tutorialDoneState(browser) }); // no camera / microphone permission
    const page = await ctx.newPage();
    const logs = [];
    page.on("console", (m) => { const t = m.text(); if (/paper-live|script|Refused|blocked|sandbox|error|Mixed|Local Network|CORS/i.test(t)) logs.push(`[${m.type()}] ${t.slice(0, 300)}`); });
    page.on("pageerror", (e) => logs.push("[pageerror] " + String(e).slice(0, 300)));
    await page.goto(BASE + mapPath, { waitUntil: "domcontentloaded" });
    const t0 = Date.now();
    let named = false;
    while (Date.now() - t0 < 90000) {
        if (!named) {
            const input = page.locator('input[type="text"]').first();
            if (await input.isVisible().catch(() => false)) { await input.fill(name); named = true; }
        }
        const clicked = await clickAllowed(page).catch(() => []);
        if (log && clicked.length) console.log(name, "clicked", clicked);
        const inGame = await page.evaluate(() => !!document.querySelector("#main-layout") && !!document.querySelector("#game canvas")).catch(() => false);
        const stillOnboarding = await page.evaluate((allowed) => [...document.querySelectorAll("button")].some((b) => allowed.includes((b.textContent || "").trim()) && b.getBoundingClientRect().width > 0), ALLOWED).catch(() => true);
        if (inGame && !stillOnboarding && named) break;
        await sleep(700);
    }
    return { ctx, page, logs, name };
}

export function overlayFrame(page) {
    return page.frames().find((f) => /\/overlay\.html/.test(f.url()));
}
export async function waitOverlay(page, timeout = 60000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
        const f = overlayFrame(page);
        if (f) {
            const st = await f.evaluate(() => window.__paper && { ready: window.__paper.ready, error: window.__paper.error }).catch(() => null);
            if (st && (st.ready || st.error)) return { frame: f, ...st };
        }
        await sleep(500);
    }
    return { frame: overlayFrame(page), ready: false, error: "timeout" };
}

// The first-visit tutorial dialog only offers "Let's go!" / "Skip tutorial" (not on our allowed list of buttons).
// Instead of clicking it, a throw-away visitor marks it done through the scripting API (player variable
// "tutorialDone", persisted in localStorage); only that single localStorage key is reused by the real test players.
let _state;
async function tutorialDoneState(browser) {
    if (_state) return _state;
    const v = await enter(browser, "Setup", "/~/paperlive/island.wam#mode=off", { raw: true });
    await sleep(2000);
    for (const f of v.page.frames()) {
        if (f === v.page.mainFrame()) continue;
        const ok = await f.evaluate(async () => { if (!window.WA) return false; await WA.onInit(); await WA.player.state.saveVariable("tutorialDone", true, { persist: true, scope: "world" }); return true; }).catch(() => false);
        if (ok) break;
    }
    await sleep(500);
    const full = await v.ctx.storageState();
    await v.ctx.close();
    await sleep(3000); // let the server drop the throw-away visitor
    _state = { cookies: [], origins: full.origins.map((o) => ({ origin: o.origin, localStorage: o.localStorage.filter((kv) => kv.name.includes("tutorialDone")) })) };
    if (!_state.origins.some((o) => o.localStorage.length)) console.warn("tutorialDone key not found in localStorage");
    return _state;
}

// Geometry of the overlay iframe in the top page (works for both the UI website and the in-map embedded iframe,
// which WorkAdventure scales with its camera zoom).
export const iframeGeom = (page) => page.evaluate(() => {
    const el = [...document.querySelectorAll("iframe")].find((f) => /overlay\.html/.test(f.src));
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, scale: r.width / el.offsetWidth };
});
export async function clickMap(page, px, py) {
    const c = await overlayFrame(page).evaluate(([x, y]) => window.__paper.project(x, y), [px, py]);
    const g = await iframeGeom(page);
    const t = Date.now();
    const pt = { x: g.x + c.x * g.scale, y: g.y + c.y * g.scale };
    await page.mouse.click(pt.x, pt.y);
    return { t, client: { x: Math.round(pt.x), y: Math.round(pt.y) } };
}
