# 可爱小岛（island）地图模板

WorkAdventure v1.35.3 用的社区小镇模板：46×34 格、32px 图块、正交、图块集内嵌在 tmj 里。
效果见 `preview.png`（全图）、`preview-plaza.png`、`preview-learning.png`，都是真实 WorkAdventure 里的截图。

## 目录内容（自包含，可直接静态托管）

| 文件 | 说明 |
|---|---|
| `town.tmj` | 模板地图，含下表所有占位符 |
| `tiles/island.png` | 唯一的图块集图片（640×672，20 列），`town.tmj` 用相对路径引用 |
| `script.js` | 地图脚本，手写纯 JS，无依赖、无需构建，`town.tmj` 的 `script` 属性用相对路径引用 |
| `tiles/LICENSE-kenney-tiny-town.txt` | Kenney 素材的 CC0 许可证原文 |
| `ASSETS.md` | 素材来源与许可证 |
| `_src/` | 生成这张图的 Python 脚本（改图用，托管时可以不带） |

## 占位符

生成器对 `town.tmj` 做纯文本替换。**替换值必须先做 JSON 字符串转义**（`"`、`\`、换行等），因为它们落在 JSON 字符串里面。

| 占位符 | 出现位置 | 说明 |
|---|---|---|
| `{{town_name}}` | 地图属性 `mapName`；`floorLayer` 里广场招牌上的文字对象 | 招牌文字 20px、左对齐，牌面约能放 5 个汉字（约 116px 宽）；更长会换行溢出牌面，需要生成器把该文字对象的 `pixelsize` 调小 |
| `{{welcome}}` | `floorLayer` 中 area 对象 `welcome` 的 `welcomeText` 属性 | 进入广场（含出生时）弹出，8 秒后自动收起，每次进图只弹一次；空字符串则不弹。弹窗锚点是对象 `welcomePopup` |
| `{{notice}}` | `floorLayer` 中 area 对象 `notice` 的 `noticeText` 属性 | 走到公告板前弹出，离开收起；空字符串则不弹。弹窗锚点是对象 `noticePopup` |
| `{{learning_url}}` | `floorLayer` 中 area 对象 `learning` 的 `openWebsite` 属性 | 学习角（台地上的桌椅书架区）。进入后提示「按空格键打开学习角」，按空格在右侧 50% 宽度打开；不依赖脚本。目标网站必须允许被 iframe 嵌入 |
| `{{door_N_url}}`（N=1..4） | 瓦片层 `door-N` 的 `exitUrl` 属性 | 例如 `other-town.tmj#entry-2`。未开通的门填什么都行（走不到） |
| `{{door_N_label}}`（N=1..4） | `floorLayer` 里门旁木牌上的文字对象 | 12px、左对齐，约能放 8 个汉字；可以是空字符串 |

`welcome`、`notice` 两项依赖 `script.js`；其余全部是地图属性，不加载脚本也生效。

## 门位

坐标是瓦片坐标 (列 x, 行 y)，左上角为 (0,0)。每个门宽 2 格。

| 门 | 方位 / 形式 | 出口层 `door-N`（`exitUrl`） | 入口层 `entry-N`（`startLayer=true`） | 外观层 | 门牌文字位置（瓦片） |
|---|---|---|---|---|---|
| 1 | 南 / 码头 | (22,30) (23,30) | (22,29) (23,29) | `door-1-open` / `door-1-closed` | (24,27) 起 4 格宽 |
| 2 | 东 / 木桥 | (42,17) (42,18) | (41,17) (41,18) | `door-2-open` / `door-2-closed` | (37,16) 起 4 格宽 |
| 3 | 北 / 码头 | (31,3) (32,3) | (31,4) (32,4) | `door-3-open` / `door-3-closed` | (33,6) 起 4 格宽 |
| 4 | 西 / 木桥 | (3,18) (3,19) | (4,18) (4,19) | `door-4-open` / `door-4-closed` | (6,16) 起 4 格宽 |

- 入口紧贴出口的岛内一侧，不重叠：从别的镇用 `...#entry-N` 过来落在入口格，不会立刻踩到出口。
- 默认出生点：瓦片层 `start`，广场上 (23..25, 20..21) 共 6 格。
- `door-N-closed`：出口格上放带 `collides=true` 的路障（码头是红白栏杆，木桥是木栅栏），外加岸上一块打叉的木牌。路障就压在出口格上，所以关着的门永远踩不到出口。
- `door-N-open`：码头尽头停一艘小帆船（上下轻晃的动画）；木桥则把桥面一直铺到地图边缘；外加岸上一块空白木牌，`{{door_N_label}}` 的文字正好压在牌面上。
- 模板里默认 `door-N-closed` 可见、`door-N-open` 不可见。

### 重要：只切 `visible` 不够，隐藏的图层碰撞仍然生效

WorkAdventure v1.35.3 里，在 tmj 中 `visible=false` 的瓦片层**碰撞照常生效**（源码 `play/src/front/Phaser/Game/GameMap/GameMapFrontWrapper.ts` 的注释写明「A layer hidden in Tiled still collides」；本模板实测：不带脚本、只把 `door-1-closed` 设为不可见，人在码头被看不见的路障挡住，过不去）。只有脚本调用 `WA.room.hideLayer()` 隐藏的图层才会失去碰撞。

生成器请二选一：

1. **推荐（不依赖脚本）**：开通一个门时，把 `door-N-closed` 整层从 `layers` 数组里删掉（或把它的 `data` 全部置 0），并把 `door-N-open` 设为 `visible=true`；未开通的门反过来，删掉 `door-N-open`（它里面的木牌也带碰撞）。
2. **只切 `visible`（依赖 `script.js`）**：`script.js` 启动时会把所有 `visible=false` 的 `door-N-open` / `door-N-closed` 层再用 `WA.room.hideLayer()` 隐藏一次，使其碰撞失效。实测可用（见下），但脚本加载失败时开通的门会被隐形路障挡住——失败方向是「过不去」，不会误放行。

## 图层一览（自下而上）

`start`、`entry-1..4`、`door-1..4`（区域层，被地面盖住，看不见）→ `water`（动画）→ `water-deep` → `shore`（动画浪花）→ `grass` → `grass-dark` → `grass-light` → `path` → `plaza` → `plateau`（台地、崖壁、台阶）→ `shadow` → `deco` → `dock` → `objects` → `door-N-closed` / `door-N-open` → `collisions`（透明碰撞图块）→ **`floorLayer`**（对象层：area、弹窗锚点、文字）→ `above`（树冠、路灯头、屋顶上方等盖在角色之上的图块）。

## 已知限制

- Tiled 文字对象在 WorkAdventure 里只支持左上角定位，没有居中，也不支持粗体；所以招牌和门牌文字都是左对齐。文字画在角色脚下（深度 0），不会挡人。
- 文字字体用对象属性 `font-family` 指定为系统中文字体栈（PingFang SC / Microsoft YaHei / Noto Sans CJK SC…），不同系统字形略有差异。
- 地图存储服务（map-storage）需要 `.wam` 文件，官方上传工具会为每个 `.tmj` 自动生成；纯静态托管时如何让 WorkAdventure 直接加载 `town.tmj` 未在本模板里验证。

## 改图

`_src/gen.py`（地图）和 `_src/tiles.py`（图块集）是生成脚本，依赖 Python 3 + Pillow：

```bash
python3 _src/gen.py <Kenney Tiny Town 的 Tilemap/tilemap_packed.png> <输出目录>
```

输出 `town.tmj`、`island.png`、填好示例值的 `island-demo.tmj`、离线渲染图 `render-demo.png` 和带碰撞标注的 `render-debug.png`。脚本会自动检查出生点到各门、公告板、学习角、篝火的连通性。
