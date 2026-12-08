// The island's pop-up rise on load, plus our figure folding up after it: screenshots right after the overlay is ready.
import { launch, enter, waitOverlay, SHOTS, sleep } from "./lib.mjs";
const b = await launch();
const A = await enter(b, "Alice", "/~/paperlive/island.wam#keys=prevent");
const ov = await waitOverlay(A.page);
const t0 = Date.now();
for (const ms of [0, 700, 1400, 2400, 4000]) {
    await sleep(Math.max(0, ms - (Date.now() - t0)));
    await A.page.screenshot({ path: SHOTS + `00-rise-${String(ms).padStart(4, "0")}ms.png` });
}
console.log("ready", ov.ready);
await b.close();
