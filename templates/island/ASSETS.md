# 素材来源与许可证

整张图只用一张图块集 `tiles/island.png`（406 个 32×32 图块），由两部分拼成，全部是 CC0，可以随地图再分发，无需署名。

| 部分 | 内容 | 作者 / 来源 | 许可证 | 链接 |
|---|---|---|---|---|
| Kenney「Tiny Town」v1.1 | 树、树丛、灌木、蘑菇、房屋（屋顶/墙/门）、栅栏、水井、蜂箱、木桶、水桶、原木、踏脚石等，全部 132 个图块（原图 16px，最近邻放大 2 倍） | Kenney (www.kenney.nl) | CC0 1.0 | https://kenney.nl/assets/tiny-town （本次下载自镜像 https://opengameart.org/content/tiny-town ） |
| 自绘图块 | 水面（4 帧动画）、岸线与浪花（4 帧动画）、沙滩、草地与深浅草斑、土路、广场石板、台地/崖壁/台阶/阴影、木栈道与木桥、小帆船（2 帧动画）、篝火（3 帧动画）、桌椅、书架、公告板、镇名招牌、门牌、路灯、路障、「未开通」牌、石头、礁石、花、草丛、贝壳 | 本项目，用 `_src/tiles.py`（Python + Pillow）程序化绘制 | CC0 1.0 | 本目录 `_src/tiles.py` |

许可证原文：`tiles/LICENSE-kenney-tiny-town.txt`（Kenney 包里自带的 License.txt）；CC0 全文见 https://creativecommons.org/publicdomain/zero/1.0/ 。

## 统一画风的处理

- 自绘图块全部在 16px 逻辑分辨率下画，再和 Kenney 图块一起最近邻放大 2 倍，像素密度一致。
- 自绘图块直接取 Kenney Tiny Town 的调色板（草 `#84c669`、描边 `#3f2631`、木 `#bd6c4a` / `#eaa56c`、石 `#c0cbdc` / `#8b9bb4` 等），只补了水、沙、石板、崖壁几种颜色；物件同样用 1px 深色描边。
- 拼好整张图块集后统一调色：饱和度降到 80%，略微提亮偏暖。所以 `tiles/island.png` 里的 Kenney 图块颜色和原包不完全相同。
- Kenney 的 1、2、43 号图块（草丛、花、踏脚石）自带草地底色，这里把底色抠成了透明，以便叠在不同深浅的草上。

## 没有用到的候选

Ninja Adventure（pixel-boy，CC0）和 Kenney 的 RPG Urban / Roguelike 系列都没有用：一套 Tiny Town 加自绘地形已经够用，混进第二套会破坏统一。

## 地图里的版权属性

- 地图属性 `mapCopyright`：`地图与自绘图块：CC0 1.0。部分图块来自 Kenney「Tiny Town」(www.kenney.nl)，CC0 1.0。`
- 图块集属性 `tilesetCopyright`：`Kenney Tiny Town (CC0, www.kenney.nl) + 自绘图块 (CC0)`
