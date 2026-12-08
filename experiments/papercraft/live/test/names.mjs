// (1) With WA's own name tags left on (names=show): how far is WA's 2D tag from the 3D figure's own label,
//     for the other player at several distances? (2) Bubble UI interaction above the overlay: the tile menu and the
//     proximity chat (type + send, the other side receives it).
import fs from "node:fs";
import { launch, enter, waitOverlay, overlayFrame, iframeGeom, SHOTS, sleep } from "./lib.mjs";
const MAP = "/~/paperlive/island.wam#keys=prevent&names=show" + (process.argv[2] || ""); const TAG = process.argv[3] || "";
const R = {};
const b = await launch();
const st = (page, fn, arg) => overlayFrame(page).evaluate(fn, arg);
const A = await enter(b, "Alice", MAP); await waitOverlay(A.page);
const B = await enter(b, "Bob", MAP); await waitOverlay(B.page);
await sleep(5000);

// ---- (2) bubble UI ----
const sendChat = async (page, text) => {
    const input = page.locator('textarea, input[placeholder*="message" i], [contenteditable=true]').first();
    if (!(await input.isVisible().catch(() => false))) return "no chat input";
    await input.click(); await input.fill(text); await page.keyboard.press("Enter"); return "sent";
};
R.chatSend = await sendChat(B.page, "hello from the paper island");
await sleep(2500);
R.chatReceivedByA = await A.page.evaluate(() => document.body.innerText.includes("hello from the paper island"));
// the chevron next to the other participant's name on the tile
const chevron = await A.page.evaluate(() => {
    const el = [...document.querySelectorAll("button, [role=button]")].find((e) => /^Bob/.test((e.textContent || "").trim()) && e.getBoundingClientRect().top < 300 && e.getBoundingClientRect().width > 0);
    if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, tag: el.tagName, text: el.textContent.trim().slice(0, 20) };
});
if (chevron) {
    const before = await A.page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.textContent.trim()).filter(Boolean));
    await A.page.mouse.click(chevron.x, chevron.y); await sleep(800);
    const after = await A.page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.textContent.trim()).filter(Boolean));
    R.tileMenu = { clicked: chevron, newButtons: after.filter((t) => !before.includes(t)).slice(0, 12) };
    await A.page.screenshot({ path: SHOTS + "07-A-tile-menu-and-chat.png" });
    await A.page.keyboard.press("Escape"); await sleep(400);
} else R.tileMenu = "no button";

// ---- (1) WA's 2D name tag vs the 3D figure, B at several places, seen by A (camera on A at the plaza) ----
async function measure(label) {
    const g = await iframeGeom(A.page);
    const fig = await st(A.page, () => { const r = Object.values(window.__paper.remotes)[0]; return r && { x: r.meshX, y: r.meshY }; });
    const p3 = await st(A.page, ([x, y]) => [window.__paper.project(x, y, 2.15), window.__paper.project(x, y, 0)], [fig.x, fig.y]);
    const tag = await A.page.evaluate(() => { const e = [...document.querySelectorAll(".username-display")].find((e) => /Bob/.test(e.textContent)); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    const label3d = { x: g.x + p3[0].x * g.scale, y: g.y + p3[0].y * g.scale }, feet3d = { x: g.x + p3[1].x * g.scale, y: g.y + p3[1].y * g.scale };
    return { label, bMap: [Math.round(fig.x), Math.round(fig.y)], waTag: tag && [Math.round(tag.x), Math.round(tag.y)], label3d: [Math.round(label3d.x), Math.round(label3d.y)],
        offsetPx: tag && [Math.round(tag.x - label3d.x), Math.round(tag.y - label3d.y)], distPx: tag && Math.round(Math.hypot(tag.x - label3d.x, tag.y - label3d.y)) };
}
R.nameOffsets = [];
const pa = await st(A.page, () => window.__paper.selfMesh);
for (const [dx, dy, label] of [[48, 0, "1.5 cells right"], [0, -96, "3 cells up"], [0, 128, "4 cells down"], [256, 0, "8 cells right"], [-224, -160, "7 left 5 up"], [192, 160, "6 right 5 down"]]) {
    await st(B.page, ([x, y]) => window.WA.player.moveTo(x, y), [pa.x + dx, pa.y + dy]);
    await sleep(1200);
    R.nameOffsets.push(await measure(label));
}
await A.page.screenshot({ path: SHOTS + "08-A-names-show-misaligned" + TAG + ".png" });
fs.writeFileSync(new URL("./result-names" + TAG + ".json", import.meta.url), JSON.stringify(R, null, 1));
console.log(JSON.stringify(R, null, 1));
await b.close();
