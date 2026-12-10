# 内置小镇

三张地图在构建时收进 `town/dist/public/maps/<slug>/`（产物，不进仓库）。入口是 `builtin.json`：`[{slug, name, specialty, mapUrl}]`。

| slug | 名字 | 特产 | 来源 |
|---|---|---|---|
| little-town | 小城镇 | tulip | `experiments/littlecity/dist/little-town.tmj` |
| pixel-island | 像素岛 | carrot | `maps/dist/island-demo.tmj` |
| paper-island | 纸艺岛 | sunflower | `experiments/papercraft/island-bake/dist/paper-island.tmj` |

地图都改名为 `town.tmj`。图块集图片按原来的相对路径一起拷。地图属性里的 `script` 会去掉（WorkAdventure 的 iframe 脚本，本运行时不用），不拷 `track.js` 和 `live/`。

小城镇另有一份 `live.json`（`experiments/littlecity/dist/live.json`，烘焙时由 `spike-wa/bake.mjs` 写出）。`build-maps.mjs` 把它拷到 `maps/little-town/live.json`，并在这张图的地图属性里加 `liveView`（string）= `/maps/little-town/live.json`。有这条属性才显示 3D 切换。像素岛和纸艺岛不加。

## 门

出口一律写成 `/t/<slug>#<入口>`。入口层带 `startLayer=true`，层名就是入口名（`start` 层也是入口）。出口格和入口格不重叠。

- **小城镇**：南边码头 `door-1`（53,75）→ 像素岛 `entry-1`。回来落在 `entry-1`（53,73）（54,73）。出生点 `start`（51,47）。
- **像素岛**：南码头 `door-1`（22,30）（23,30）→ 小城镇 `entry-1`；东码头 `door-2`（42,17）（42,18）→ 纸艺岛 `from-island-demo`。从南边来落在 `entry-1`（22,29）（23,29），从东边来落在 `entry-2`（41,17）（41,18）。`door-3`、`door-4` 原来是空地址，已去掉 `exitUrl`，不是门。
- **纸艺岛**：东码头 `to-island-demo`（38,12）（38,13）→ 像素岛 `entry-2`。从像素岛来落在 `from-island-demo`（35,12）（36,12）（35,13）（36,13）。

这样小城镇 ↔ 像素岛 ↔ 纸艺岛，每条都有去有回。

## 地块

对象层名叫 `plots`，矩形对象的 `name` 是 `plot-1`…，属性 `kind=garden`。地块盖住的格子都能走，也不压在出口上。

- 小城镇：Little City 里 `floor === 'garden'` 的格子，在 `spike-wa/bake.mjs` 里合并成 1–4 格的矩形，按画面格子写到 `experiments/littlecity/out/plots.json`，这里再收进地图。最多 24 块。
- 像素岛、纸艺岛：出生点附近各 6 块 2×2 的可走空地。

## 怎么跑

小城镇的菜地要先烘焙（Little City 的 vite 开在 5179，不要另开一个）：

```sh
cd experiments/littlecity && ./build.sh 7
cd town && node scripts/build-maps.mjs
```

`build-maps.mjs` 会用 `parseTmj` / `resolveExit` 检查三张图：入口都在、出口目标是这三镇之一、对方入口存在、可走格和地块数会打出来。检查失败则退出码非 0。
