# Little City 小镇烘焙成 WorkAdventure 地图（实验）

[Little City](https://github.com/yaoderek/littlecity.io)（MIT，Derek Yao）负责小镇的样子和编辑器，WorkAdventure 负责多人、音视频和串门。
一个小镇在 Little City 里只是一串几百字符的小镇码（种子 + 搭建记录），这里把它渲染成一张 60° 斜俯视的大图，再按它的格子数据算出哪里能走，做成 WorkAdventure 地图。

- `spike-wa/`：放进 Little City 克隆里用的页面和烘焙脚本（`index.html`、`main.ts` 用它自己的代码长出或解码小镇并渲染；`bake.mjs` 输出 base.png、walk.json、doors.json）。
- `build.sh`：一条龙。`./build.sh 7` 用种子 7，`CODE=<小镇码> ./build.sh` 用玩家自己搭的小镇。需要 Little City 克隆（`LC`，里面放好 `spike-wa/`）并且 vite 开在 5179 端口。
- `finish.mjs`：压缩图片、写上版权说明。`upload.sh`：传到 map-storage 的 `littletown` 目录。
- `verify.mjs --host https://town.aastar.io [--no-door]`：无头浏览器里真的走一遍（不给摄像头和麦克风权限）。

实测（种子 7）：96×96 格，可走 2748 格，其中 2744 格连成一片；出生点正确；四个方向走都会在房子、崖、海前停下，从没进过不能走的格子。

还没做：人走到房子后面时被房子挡住的前景层；栅栏和围墙挡路；门的自动走路测试（机器人沿路线走到一半卡住，还没走到门）；地图图片 4.5 MB 偏大；烘焙后小人和昼夜不会动。
