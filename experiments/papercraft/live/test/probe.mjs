import { launch, enter, waitOverlay, overlayFrame, iframeGeom, sleep } from "./lib.mjs";
const b = await launch();
const A = await enter(b, "Probe", "/~/paperlive/island.wam#keys=prevent");
await waitOverlay(A.page); await sleep(4000);
const pts = [[24, 17], [26, 16], [20, 18], [14, 15]];
for (const [c, r] of pts) {
  const p = await overlayFrame(A.page).evaluate(([x, y]) => window.__paper.project(x, y), [c * 32 + 16, r * 32 + 16]);
  const g = await iframeGeom(A.page);
  const x = g.x + p.x * g.scale, y = g.y + p.y * g.scale;
  console.log(c, r, Math.round(x), Math.round(y), await A.page.evaluate(([x, y]) => { const out = []; for (let e = document.elementFromPoint(x, y); e && out.length < 6; e = e.parentElement) out.push(e.tagName + (e.id ? "#" + e.id : "") + (e.className && typeof e.className === "string" ? "." + e.className.split(" ").slice(0, 3).join(".") : "")); return out.join(" < "); }, [x, y]));
}
await b.close();
