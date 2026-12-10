# Little City 小镇烘焙成 WorkAdventure 地图（实验）

[Little City](https://github.com/yaoderek/littlecity.io)（MIT，Derek Yao）负责小镇的样子和编辑器，WorkAdventure 负责多人、音视频和串门。
一个小镇在 Little City 里只是一串几百字符的小镇码（种子 + 搭建记录），这里把它渲染成一张 60° 斜俯视的大图，再按它的格子数据算出哪里能走，做成 WorkAdventure 地图。

- `spike-wa/`：放进 Little City 克隆里用的页面和烘焙脚本（`index.html`、`main.ts` 用它自己的代码长出或解码小镇并渲染；`bake.mjs` 输出 base.png、walk.json、doors.json，以及 `out/live.json`：每个 32px 格子中心落在哪一列地面顶面上、对应的世界坐标）。
- `build.sh`：一条龙。`./build.sh 7` 用种子 7，`CODE=<小镇码> ./build.sh` 用玩家自己搭的小镇。需要 Little City 克隆（`LC`，里面放好 `spike-wa/`）并且 vite 开着。页面地址用 `URL`（默认 `http://127.0.0.1:5179`）。`live.json` 会拷进 `dist/`。
- `finish.mjs`：压缩图片、写上版权说明。`upload.sh`：传到 map-storage 的 `littletown` 目录。
- `verify.mjs --host https://town.aastar.io [--no-door]`：无头浏览器里真的走一遍（不给摄像头和麦克风权限）。

实测（种子 7）：96×96 格，可走 2471 格，其中 2415 格从出生点连成一片；出生点正确；四个方向走都会在房子、崖、海前停下，从没进过不能走的格子。前景层（fg.png）已由两遍渲染（完整小镇 vs 去掉 blocks/edges 的 bare 版）diff 出立物像素，再只留每个占地格子半高北缘以上的部分合成，约 122 万像素，检查图见 `shots/fg-check.png`（红格 = 碰撞，其上叠的就是前景）。栅栏和围墙（world.edges 里的 fence/wall 边）已按投影线段涂成不能走（种子 7 共 277 格）。门在最南边码头尽头 [53,75]，从出生点 BFS 可达；本地用 16×16 身体模型按 verify.mjs 的路线模拟可走到门。

还没做：门的线上自动走路测试（verify.mjs 的机器人逻辑已改为每段走完先对中再走，本地模拟通过，但还没跑 `node verify.mjs --host https://town.aastar.io` 实测）；地图图片 4.5 MB 偏大；烘焙后小人和昼夜不会动。
