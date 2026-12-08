// Where do WA's own UI pieces sit relative to the overlay while two players are in a proximity bubble?
import { launch, enter, waitOverlay, SHOTS, sleep } from "./lib.mjs";
const mode = process.argv[2] || "full";
const b = await launch();
const A = await enter(b, "Alice", `/~/paperoverlay/paper-a.wam#mode=${mode}`);
if (mode !== "off") console.log("A overlay", (await waitOverlay(A.page)).ready);
const B = await enter(b, "Bob", `/~/paperoverlay/paper-a.wam#mode=${mode}`);
if (mode !== "off") console.log("B overlay", (await waitOverlay(B.page)).ready);
await sleep(5000);
await A.page.screenshot({ path: SHOTS + `bubble-${mode}-A.png` });
console.log(JSON.stringify(await A.page.evaluate(() => {
    const info = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); const chain = []; for (let n = e; n && n !== document.body; n = n.parentElement) { const z = getComputedStyle(n).zIndex; if (z !== "auto") chain.push((n.id || n.tagName) + ":" + z); }
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { rect: [r.x, r.y, r.width, r.height].map(Math.round), zChain: chain.join(" < "), topAtCenter: top ? top.tagName + "#" + top.id.slice(0, 14) : null, coveredByOverlay: !!top && top.tagName === "IFRAME" && !e.contains(top) }; };
    const out = {};
    for (const sel of ["#cameras-container", "#presentation-layout", "[data-testid=cameras-container] video", "[data-testid=cameras-container] > *", "#highlighted-media", 'iframe[id^="ui-website-"]', "#game canvas", "#game iframe", ".video-container", "[data-testid=pip-local-camera-overlay]"]) out[sel] = info(document.querySelector(sel));
    out.mediaBoxes = [...document.querySelectorAll("[data-testid=cameras-container] *")].filter((e) => /media|video|camera/i.test(e.className + e.id) && e.getBoundingClientRect().width > 40).slice(0, 6).map((e) => ({ cls: String(e.className).slice(0, 50), ...info(e) }));
    out.buttons = [...document.querySelectorAll("button")].filter((x) => x.getBoundingClientRect().width > 0).map((x) => (x.textContent || "").trim().slice(0, 24) + "|" + (x.getAttribute("data-testid") || x.id || "")).slice(0, 40);
    return out;
}), null, 1));
await b.close();
