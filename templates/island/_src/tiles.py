"""可爱小岛图块集生成器。
全部图块在 16px 逻辑分辨率下绘制，最后最近邻放大 2 倍为 32px。
来源：Kenney Tiny Town（CC0）+ 本脚本程序化绘制（CC0）。
"""
import math
from PIL import Image, ImageDraw, ImageEnhance

T = 16
COLS = 20

# ---- 调色板（以 Kenney Tiny Town 为基准，自绘部分只用这些颜色 + 水/沙几种补色）----
P = {
    '.': (0, 0, 0, 0),
    'o': (0x3f, 0x26, 0x31, 255),   # 描边
    'w': (0xbd, 0x6c, 0x4a, 255),   # 木
    'l': (0xea, 0xa5, 0x6c, 255),   # 浅木 / 土路
    'L': (0xfe, 0xc9, 0x9c, 255),   # 更浅
    'd': (0x76, 0x3b, 0x36, 255),   # 深木
    's': (0xc0, 0xcb, 0xdc, 255),   # 石浅
    'g': (0x8b, 0x9b, 0xb4, 255),   # 石中
    'G': (0x5a, 0x69, 0x88, 255),   # 石深
    'W': (0xff, 0xff, 0xff, 255),
    'r': (0xc3, 0x4b, 0x35, 255),
    'R': (0xf2, 0x84, 0x62, 255),
    'y': (0xfd, 0xbe, 0x53, 255),
    'O': (0xe3, 0x86, 0x28, 255),
    'n': (0x84, 0xc6, 0x69, 255),   # 草
    'm': (0x65, 0xa5, 0x56, 255),   # 草暗
    'N': (0x47, 0x9f, 0x4a, 255),   # 树暗
    'h': (0x8b, 0xd8, 0x7d, 255),   # 草亮
    'p': (0xf6, 0xec, 0xd6, 255),   # 纸
    'k': (0xee, 0xa9, 0xb8, 255),   # 粉
    'v': (0xb9, 0xa3, 0xe0, 255),   # 淡紫
    'b': (0x6e, 0xb8, 0xc8, 255),   # 水
    'B': (0x93, 0xd1, 0xd6, 255),   # 水亮
    'c': (0x58, 0xa2, 0xba, 255),   # 水深
    'a': (0xf3, 0xdc, 0xa9, 255),   # 沙
    'A': (0xe3, 0xc4, 0x8c, 255),   # 湿沙
}
GRASS = P['n']
GRASS_D = (0x73, 0xb5, 0x5f, 255)   # 暗草斑
GRASS_L = (0x97, 0xd4, 0x7c, 255)   # 亮草斑 / 台地
FOAM = (0xf4, 0xfb, 0xf6, 255)
PAVE = (0xdc, 0xd5, 0xc3, 255)
PAVE_D = (0xbf, 0xb5, 0xa2, 255)
PAVE_L = (0xea, 0xe5, 0xd6, 255)
ROCK = (0xc9, 0x9a, 0x73, 255)
ROCK_D = (0xa8, 0x76, 0x58, 255)
ROCK_L = (0xde, 0xb4, 0x8a, 255)


def hsh(x, y, s=0):
    n = (x * 374761393 + y * 668265263 + s * 2147483647) & 0xffffffff
    n = (n ^ (n >> 13)) * 1274126177 & 0xffffffff
    return ((n ^ (n >> 16)) & 0xffff) / 65535.0


class Sheet:
    def __init__(self):
        self.tiles = []      # (name, img)
        self.index = {}
        self.props = {}      # id -> dict
        self.anims = {}      # id -> [(name, dur)]

    def add(self, name, img, collides=False):
        assert name not in self.index, name
        assert img.size == (T, T), (name, img.size)
        self.index[name] = len(self.tiles)
        self.tiles.append((name, img))
        if collides:
            self.props[self.index[name]] = {'collides': True}
        return self.index[name]

    def add_block(self, name, img, collides=False):
        """把 w*h 格的大图切成 name_x_y 图块。"""
        w, h = img.size[0] // T, img.size[1] // T
        for y in range(h):
            for x in range(w):
                self.add(f'{name}_{x}_{y}', img.crop((x * T, y * T, x * T + T, y * T + T)), collides)

    def anim(self, name, frames, dur):
        self.anims[self.index[name]] = [(f, dur) for f in frames]

    def gid(self, name):
        return self.index[name] + 1

    def image(self, grade=True):
        rows = (len(self.tiles) + COLS - 1) // COLS
        im = Image.new('RGBA', (COLS * T, rows * T), (0, 0, 0, 0))
        for i, (_, t) in enumerate(self.tiles):
            im.paste(t, ((i % COLS) * T, (i // COLS) * T))
        if grade:
            im = color_grade(im)
        return im.resize((im.size[0] * 2, im.size[1] * 2), Image.NEAREST)


def color_grade(im):
    """统一调色：整体降饱和、略微提亮偏暖，让 Kenney 素材和自绘部分落在同一套低饱和色里。"""
    a = im.getchannel('A')
    rgb = im.convert('RGB')
    rgb = ImageEnhance.Color(rgb).enhance(0.80)
    r, g, b = rgb.split()
    r = r.point(lambda v: min(255, int(v * 1.02 + 6)))
    g = g.point(lambda v: min(255, int(v * 1.00 + 5)))
    b = b.point(lambda v: min(255, int(v * 0.97 + 5)))
    out = Image.merge('RGB', (r, g, b)).convert('RGBA')
    out.putalpha(a)
    return out


def new():
    return Image.new('RGBA', (T, T), (0, 0, 0, 0))


def art(rows, w=T, h=None):
    h = h or len(rows)
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    for y, row in enumerate(rows):
        assert len(row) == w, (len(row), row)
        for x, ch in enumerate(row):
            im.putpixel((x, y), P[ch])
    return im


def outline(im, col=None):
    """给不透明形状加 1px 深色描边（Kenney 风格）。"""
    col = col or P['o']
    w, h = im.size
    src = im.load()
    out = im.copy()
    o = out.load()
    for y in range(h):
        for x in range(w):
            if src[x, y][3] == 0:
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    xx, yy = x + dx, y + dy
                    if 0 <= xx < w and 0 <= yy < h and src[xx, yy][3] == 255:
                        o[x, y] = col
                        break
    return out


# ------------------------------------------------------------------
# marching squares 过渡图块：角位 TL=1 TR=2 BL=4 BR=8
# ------------------------------------------------------------------
def field(combo, px, py):
    tl, tr, bl, br = combo & 1, (combo >> 1) & 1, (combo >> 2) & 1, (combo >> 3) & 1
    u = (px + 0.5) / T
    v = (py + 0.5) / T
    f = tl * (1 - u) * (1 - v) + tr * u * (1 - v) + bl * (1 - u) * v + br * u * v
    wob = math.sin(2 * math.pi * (px + 0.5) / T * 2 + 1.1) * math.cos(2 * math.pi * (py + 0.5) / T + 0.3) \
        + 0.6 * math.sin(2 * math.pi * (py + 0.5) / T * 2 + 2.0)
    return f + 0.035 * wob * 4 * f * (1 - f)


def ms(painter, combo):
    im = new()
    for py in range(T):
        for px in range(T):
            c = painter(field(combo, px, py), px, py, field(combo, px, py + 1), combo)
            if c:
                im.putpixel((px, py), c)
    return im


def add_ms(sheet, prefix, painter):
    for c in range(1, 16):
        sheet.add(f'{prefix}_{c}', ms(painter, c))


# ---- 各地形的着色器 ----
def paint_shore(frame):
    fo = [0.10, 0.13, 0.16, 0.13][frame]
    def p(f, px, py, fd, combo):
        thr = 0.30
        if f > thr:
            if f < thr + 0.07:
                return P['A']
            if hsh(px, py, 3) > 0.94:
                return P['A']
            return P['a']
        if f > thr - fo:
            # 浪花，带缺口
            if hsh(px + frame * 5, py, 11) > 0.80:
                return P['B']
            return FOAM
        if f > thr - fo - 0.07:
            return P['B']
        if f > 0.03 and f > thr - fo - 0.12 and (px + py + frame) % 2 == 0:
            return P['B']
        return None
    return p


def paint_grass(f, px, py, fd, combo):
    if f > 0.5:
        if fd <= 0.5 or field(combo, px, py + 2) <= 0.5:
            return P['m']          # 朝南的草沿稍厚，像一点点小坎
        if f < 0.56 and hsh(px, py, 5) > 0.45:
            return P['m']
        return GRASS
    return None


def paint_tone(col):
    def p(f, px, py, fd, combo):
        if f > 0.56:
            return col
        if f > 0.44 and (px + py) % 2 == 0:
            return col
        return None
    return p


def dirt_pix(px, py):
    r = hsh(px, py, 21)
    if r > 0.965:
        return P['L']
    if r < 0.03:
        return (0xcf, 0x82, 0x54, 255)
    return P['l']


def paint_path(f, px, py, fd, combo):
    if f > 0.5:
        if f < 0.57 and hsh(px, py, 8) > 0.35:
            return (0xd9, 0x92, 0x60, 255)
        return dirt_pix(px, py)
    if f > 0.42 and hsh(px, py, 9) > 0.45:
        return P['m']
    return None


def pave_pix(px, py):
    # 错缝石板，16px 周期
    row = py // 4
    off = 0 if row % 2 == 0 else 4
    if py % 4 == 3:
        return PAVE_D
    if (px + off) % 8 == 7:
        return PAVE_D
    if py % 4 == 0 and hsh(px // 2, row, 31) > 0.6:
        return PAVE_L
    return PAVE


def paint_pave(f, px, py, fd, combo):
    if f > 0.5:
        if f < 0.56:
            return PAVE_D
        return pave_pix(px, py)
    if f > 0.44 and hsh(px, py, 9) > 0.5:
        return P['m']
    return None


def paint_deep(f, px, py, fd, combo):
    c = (0x58, 0xa2, 0xba, 150)
    if f > 0.6:
        return c
    if f > 0.4 and (px + py) % 2 == 0:
        return c
    return None


# ------------------------------------------------------------------
def water_frame(variant, frame):
    im = Image.new('RGBA', (T, T), P['b'])
    d = im.load()
    if variant == 0:
        dashes = [(2, 3, 4, 1), (10, 11, 3, -1)]
    elif variant == 1:
        dashes = [(7, 6, 3, 1), (1, 13, 2, -1), (12, 1, 2, 1)]
    else:
        dashes = []
    for (x, y, ln, dr) in dashes:
        ph = frame
        ln2 = ln + (1 if ph in (1, 2) else 0)
        x0 = x + dr * (ph // 2)
        for i in range(ln2):
            d[(x0 + i) % T, y] = P['B']
        if ph in (2, 3):
            d[(x0 + 1) % T, (y + 1) % T] = P['c']
    return im


def plank_tile(vertical, edges):
    """木栈道。edges: 含 'N','E','S','W' 的集合，表示该侧是外沿（画描边和桩）。"""
    im = Image.new('RGBA', (T, T), P['l'])
    d = im.load()
    for y in range(T):
        for x in range(T):
            a, b = (x, y) if vertical else (y, x)   # a: 垂直于木板长向的坐标
            if vertical:
                seam = (y % 8 == 7)
                nail = (y % 8 == 3 and x in (3, 12))
            else:
                seam = (x % 8 == 7)
                nail = (x % 8 == 3 and y in (3, 12))
            c = P['l']
            if seam:
                c = P['w']
            elif nail:
                c = P['w']
            elif hsh(x, y, 40) > 0.93:
                c = P['L']
            d[x, y] = c
    for e in edges:
        for i in range(T):
            if e == 'N':
                d[i, 0] = P['o']; d[i, 1] = P['d']
            if e == 'S':
                d[i, 15] = P['o']; d[i, 14] = P['d']; d[i, 13] = P['w']
            if e == 'W':
                d[0, i] = P['o']; d[1, i] = P['d']
            if e == 'E':
                d[15, i] = P['o']; d[14, i] = P['d']
    return im


def cliff_face(left, right, part):
    """朝南的崖壁，2 格高：part='top'（带草沿）/ 'bot'（落地）。left/right: 该侧是否为端头。"""
    im = new()
    d = im.load()
    for y in range(T):
        gy = y if part == 'top' else y + T      # 0..31
        for x in range(T):
            if gy == 0:
                c = GRASS_L
            elif gy == 1:
                c = P['m']
            elif gy == 2:
                c = P['o']
            elif gy == 30:
                c = P['o']
            elif gy > 30:
                c = None
            else:
                band = gy - 3
                c = ROCK
                if gy == 3:
                    c = ROCK_L
                row = band // 6
                if band % 6 == 5 and hsh(x // 3, row, 50) > 0.25:
                    c = ROCK_D
                if (x + row * 5) % 8 == 0 and band % 6 != 5 and hsh(x, row, 51) > 0.35:
                    c = ROCK_D
                if band % 6 == 0 and hsh(x // 2, row, 52) > 0.7:
                    c = ROCK_L
                if gy >= 28:
                    c = ROCK_D
            if c:
                d[x, y] = c
    for side, xs in ((left, (0, 1, 2)), (right, (15, 14, 13))):
        if not side:
            continue
        for y in range(T):
            gy = y if part == 'top' else y + T
            d[xs[0], y] = (0, 0, 0, 0)
            d[xs[1], y] = P['o'] if 0 < gy < 30 else (0, 0, 0, 0)
            if gy == 29:
                d[xs[1], y] = (0, 0, 0, 0); d[xs[2], y] = P['o']
            if gy == 30:
                d[xs[2], y] = (0, 0, 0, 0)
    return im


def stairs_tile(left, right):
    im = new()
    d = im.load()
    for y in range(T):
        for x in range(T):
            s = y % 4
            c = PAVE_L if s == 0 else PAVE if s in (1, 2) else PAVE_D
            d[x, y] = c
    if left:
        for y in range(T):
            d[0, y] = P['o']; d[1, y] = PAVE_D
    if right:
        for y in range(T):
            d[15, y] = P['o']; d[14, y] = PAVE_D
    return im


def plateau_top(n, e, w):
    """台地顶面（不透明亮草），n/e/w 表示该侧为台地外沿。"""
    im = Image.new('RGBA', (T, T), GRASS_L)
    d = im.load()
    for y in range(T):
        for x in range(T):
            if hsh(x, y, 60) > 0.985:
                d[x, y] = P['h']
    for i in range(T):
        if n:
            d[i, 0] = P['o']; d[i, 1] = P['m']
        if w:
            d[0, i] = P['o']; d[1, i] = ROCK_D; d[2, i] = P['m']
        if e:
            d[15, i] = P['o']; d[14, i] = ROCK_D; d[13, i] = P['m']
    if n and w:
        for (x, y) in ((0, 0), (1, 0), (0, 1)):
            d[x, y] = (0, 0, 0, 0)
        d[1, 1] = P['o']; d[2, 0] = P['o']; d[0, 2] = P['o']; d[2, 1] = P['m']; d[1, 2] = ROCK_D
    if n and e:
        for (x, y) in ((15, 0), (14, 0), (15, 1)):
            d[x, y] = (0, 0, 0, 0)
        d[14, 1] = P['o']; d[13, 0] = P['o']; d[15, 2] = P['o']; d[13, 1] = P['m']; d[14, 2] = ROCK_D
    return im


def shadow_tile(kind):
    im = new()
    d = im.load()
    for y in range(T):
        for x in range(T):
            a = 0
            if kind == 'S':          # 崖壁正下方
                a = 95 if y < 3 else 55 if y < 6 else 0
                if y == 6 and x % 2 == 0:
                    a = 55
            elif kind == 'E':        # 台地东侧（光从左上来）
                a = 70 if x < 3 else 0
                if x == 3 and y % 2 == 0:
                    a = 70
            if a:
                d[x, y] = (0x2f, 0x3a, 0x44, a)
    return im


# ------------------------------------------------------------------
# 手绘小物件
# ------------------------------------------------------------------
def spr_campfire(frame):
    base = [
        "................",
        "................",
        "................",
        "................",
        "................",
        "................",
        "................",
        "................",
        "................",
        "................",
        "..ss........ss..",
        ".sgwwwwddwwwwgs.",
        ".ggwdwwwwwwdwgg.",
        "..gsddwwwwddsg..",
        "...ggssggssgg...",
        "................",
    ]
    flames = [[
        "................",
        "................",
        ".......O........",
        "......OO........",
        "......OyO.......",
        ".....OOyO..O....",
        ".....OyyOO.O....",
        "....OOyyyOOO....",
        "....OyyWyyOO....",
        "....OyWWWyO.....",
        ".....OyWyO......",
    ], [
        "................",
        "................",
        "................",
        "........O.......",
        "....O..OO.......",
        "....O..OyO......",
        "....OOOyyO......",
        "....OyOyyOO.....",
        "....OyyWyyO.....",
        "....OyWWWyO.....",
        ".....OyWyO......",
    ], [
        "................",
        ".........O......",
        "........OO......",
        ".......OOO......",
        "......OOyO......",
        "......OyyOO.....",
        ".....OOyyyO.O...",
        "....OOyyWyOOO...",
        "....OyyWWyyO....",
        "....OyWWWyO.....",
        ".....OyWyO......",
    ]]
    im = art(base)
    fl = art(flames[frame] + ["................"] * 5)
    im2 = new()
    im2.alpha_composite(outline(im))
    im2.alpha_composite(outline(fl, P['r']))
    # 柴堆压在火焰下半
    low = im.crop((0, 11, T, T))
    im2.alpha_composite(low, (0, 11))
    return im2


def spr_from(rows):
    return outline(art(rows))


SPR = {}
SPR['table_l'] = [
    "................",
    "................",
    "..llllllllllllll",
    ".lLLLLLLLLLLLLLL",
    ".lLLLLLLLLLLLLLL",
    ".lllllllllllllll",
    ".lllllllllllllll",
    ".lllllllllllllll",
    ".lLLLLLLLLLLLLLL",
    ".lllllllllllllll",
    ".wwwwwwwwwwwwwww",
    ".wwwwwwwwwwwwwww",
    "..dd............",
    "..dd............",
    "..dd............",
    "................",
]
SPR['table_r'] = [r[::-1] for r in SPR['table_l']]
SPR['stool'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    ".....llllll.....",
    "....lLLLLLLl....",
    "....lLLllLLl....",
    "....lLLLLLLl....",
    "....wllllllw....",
    "....wwwwwwww....",
    ".....d....d.....",
    ".....d....d.....",
    "................",
    "................",
    "................",
]
SPR['book_open'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "...ppppp.ppppp..",
    "..pppppp.pppppp.",
    "..pggggp.pggggp.",
    "..pppppp.pppppp.",
    "..pggggp.pgggpp.",
    "..pppppp.pppppp.",
    "...rrrrrrrrrrr..",
    "................",
    "................",
    "................",
]
# 书架 16x32
SHELF = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    ".wwwwwwwwwwwwww.",
    ".wllllllllllllw.",
    ".wddddddddddddw.",
    ".wrRdyydGGdvvdw.",
    ".wrRdyydGGdvvdw.",
    ".wrRdyydGsdvvdw.",
    ".wrRdyydGGdvvdw.",
    ".wllllllllllllw.",
    ".wddddddddddddw.",
    ".wdGGdkkdnndrrw.",
    ".wsGGdkkdnndrrw.",
    ".wdGGdkpdnmdrRw.",
    ".wdGGdkkdnndrrw.",
    ".wllllllllllllw.",
    ".wddddddddddddw.",
    ".wyydvvdddrRdGw.",
    ".wyydvvdppryysw.",
    ".wyydvvdpprRdGw.",
    ".wyydvvdddrrdGw.",
    ".wllllllllllllw.",
    ".wwwwwwwwwwwwww.",
    ".ww..........ww.",
    ".dd..........dd.",
    "................",
    "................",
    "................",
]
# 公告板 32x32
BOARD = [
    "................................",
    "................................",
    "................................",
    "................................",
    "....wwwwwwwwwwwwwwwwwwwwwwww....",
    "...wwllllllllllllllllllllllww...",
    "..wwwwwwwwwwwwwwwwwwwwwwwwwwww..",
    "..wwLLLLLLLLLLLLLLLLLLLLLLLLww..",
    "..wwLpppppppLLLyyyyyLLppppppww..",
    "..wwLprpppppLLLyyryyLLpgggpLww..",
    "..wwLpgggggpLLLyyyyyLLppppppww..",
    "..wwLpppppppLLLyyyyyLLpgggpLww..",
    "..wwLpggggppLLLLLLLLLLppppppww..",
    "..wwLpppppppLLkkkkkkLLLLLLLLww..",
    "..wwLpgggggpLLkkrkkkLLvvvvvLww..",
    "..wwLpppppppLLkkkkkkLLvvrvvLww..",
    "..wwLLLLLLLLLLkkkkkkLLvvvvvLww..",
    "..wwLLLLLLLLLLLLLLLLLLLLLLLLww..",
    "..wwwwwwwwwwwwwwwwwwwwwwwwwwww..",
    "...wddddddddddddddddddddddddw...",
    "....ww....................ww....",
    "....ww....................ww....",
    "....ww....................ww....",
    "....ww....................ww....",
    "....ww....................ww....",
    "....dd....................dd....",
    "....dd....................dd....",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
]
# 路灯 16x32
LAMP = [
    "................",
    "................",
    "................",
    "................",
    ".....GGGGGG.....",
    "....GGGGGGGG....",
    ".....GyyyyG.....",
    ".....GyWWyG.....",
    ".....GyWWyG.....",
    ".....GyyyyG.....",
    ".....GGGGGG.....",
    "......GggG......",
    ".......gg.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    ".......gG.......",
    "......ggGG......",
    ".....gggGGG.....",
    ".....GGGGGG.....",
    "................",
    "................",
    "................",
]
SPR['rock1'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "......ssss......",
    "....ssssssgg....",
    "...sssWsssggg...",
    "...ssssssgggg...",
    "..sssssssggggG..",
    "..ssssggggggGG..",
    "..gggggggggGGG..",
    "...gggGGGGGGG...",
    "................",
    "................",
]
SPR['rock2'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    ".........sss....",
    "...ss...sssgg...",
    "..sssg..ssgggG..",
    "..ssgG..sggGGG..",
    "..gGGG...GGGG...",
    "................",
    "................",
    "................",
]
SPR['rock_water'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    ".......sss......",
    ".....sssssg.....",
    "....ssWsssgg....",
    "....sssssgggG...",
    "...sssssggggG...",
    "...ssggggggGG...",
    "..BgggggGGGGGB..",
    ".BBBGGGGGGGGBBB.",
    "..BBBBBBBBBBBB..",
    "................",
    "................",
]
# 不描边的小装饰（花、草丛）
DECO = {}
DECO['flower_w'] = [
    "................",
    "................",
    "................",
    "...W............",
    "..WyW.......W...",
    "...W.......WyW..",
    "...m........W...",
    "............m...",
    "................",
    "......W.........",
    ".....WyW........",
    "......W.........",
    "......m.........",
    "................",
    "................",
    "................",
]
DECO['flower_p'] = [
    "................",
    "................",
    ".........k......",
    "........kyk.....",
    ".........k......",
    ".........m......",
    "................",
    "..k.............",
    ".kyk........k...",
    "..k........kyk..",
    "..m.........k...",
    "............m...",
    "................",
    "................",
    "................",
    "................",
]
DECO['flower_y'] = [
    "................",
    "................",
    "................",
    "................",
    ".....y..........",
    "....yOy.........",
    ".....y....y.....",
    ".....m...yOy....",
    "..........y.....",
    "..........m.....",
    "...v............",
    "..vyv...........",
    "...v............",
    "...m............",
    "................",
    "................",
]
DECO['tuft1'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "..........m.....",
    ".........m.m....",
    "..........mm....",
    "................",
    "................",
    "...m.m..........",
    "...mmm..........",
    "....m...........",
    "................",
    "................",
    "................",
]
DECO['tuft2'] = [
    "................",
    "................",
    "....hh..........",
    "...hh...........",
    "................",
    "................",
    "................",
    "...........hh...",
    "..........hh....",
    "................",
    "................",
    ".....h..........",
    "....hh..........",
    "................",
    "................",
    "................",
]
DECO['shell'] = [
    "................",
    "................",
    "................",
    "................",
    "..........kk....",
    ".........kWWk...",
    "..........kk....",
    "................",
    "................",
    "................",
    "...AA...........",
    "..AWWA..........",
    "...AA...........",
    "................",
    "................",
    "................",
]
# 小帆船 32x32
BOAT = [
    "................................",
    "...............d................",
    "...............dWW..............",
    "...............dWWWW............",
    "...............dWWWWW...........",
    "..............WdWWWWWWW.........",
    ".............WWdWWWWWWWW........",
    "............WWWdWWWWWWWWW.......",
    "...........WWWWdWWWWWWWWWW......",
    "..........WWWWWdWWWWWWWWWWW.....",
    ".........WWWWWWdWWWWWWWWWWWW....",
    "........sWWWWWWdWWWWWWWWWWWWs...",
    ".......ssWWWWWWdWWWWWWWWWWWss...",
    "......sssssssssdsssssssssss.....",
    "...............d................",
    "...............d................",
    "..wwwwwwwwwwwwwdwwwwwwwwwwwwww..",
    "..wllllllllllllllllllllllllllw..",
    "...wllllllllllllllllllllllllw...",
    "...wwwwwwwwwwwwwwwwwwwwwwwwww...",
    "....wwrrrrrrrrrrrrrrrrrrrrww....",
    ".....wwwwwwwwwwwwwwwwwwwwww.....",
    "......dddddddddddddddddddd......",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
]
SPR['closed_sign'] = [
    "................",
    "................",
    "..llllllllllll..",
    ".lLLLLLLLLLLLLl.",
    ".lLrrLLLLLLrrLl.",
    ".lLLrrLLLLrrLLl.",
    ".lLLLrrLLrrLLLl.",
    ".lLLLLrrrrLLLLl.",
    ".lLLLrrLLrrLLLl.",
    ".lLLrrLLLLrrLLl.",
    ".lLrrLLLLLLrrLl.",
    ".lwwwwwwwwwwwwl.",
    "......wddw......",
    "......wddw......",
    "......wddw......",
    "................",
]
SPR['barrier_l'] = [
    "................",
    "................",
    "................",
    "..www...........",
    "..wLw...........",
    "..wlwrrrWWWrrrWW",
    "..wlwrrrWWWrrrWW",
    "..wlw...........",
    "..wlw...........",
    "..wlwWWWrrrWWWrr",
    "..wlwWWWrrrWWWrr",
    "..wlw...........",
    "..wdw...........",
    "..wdw...........",
    "..ddd...........",
    "................",
]
SPR['barrier_r'] = [
    "................",
    "................",
    "................",
    "...........www..",
    "...........wLw..",
    "WrrrWWWrrrWwlw..",
    "WrrrWWWrrrWwlw..",
    "...........wlw..",
    "...........wlw..",
    "rWWWrrrWWWrwlw..",
    "rWWWrrrWWWrwlw..",
    "...........wlw..",
    "...........wdw..",
    "...........wdw..",
    "...........ddd..",
    "................",
]
SPR['post'] = [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "......www.......",
    ".....wLLlw......",
    ".....wllww......",
    ".....wlwww......",
    ".....wlwdw......",
    ".....wlwdw......",
    ".....wwddw......",
    "......ddd.......",
    "................",
    "................",
]
SPR['lantern'] = [
    "................",
    "................",
    "................",
    "......GGGG......",
    ".....GGGGGG.....",
    "......yyyy......",
    "......yWWy......",
    "......yWWy......",
    "......yyyy......",
    ".....GGGGGG.....",
    ".......gg.......",
    ".......gG.......",
    ".......gG.......",
    "......ggGG......",
    "................",
    "................",
]
# 招牌：左柱 / 中段 / 右柱，16x32（上半是牌面，下半是柱脚）
SIGN_L = [
    "................",
    "................",
    "....www.........",
    "...wwLww........",
    "...wwlwwwwwwwwww",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwLLLLLLLLL",
    "...wwlwlllllllll",
    "...wwlwwwwwwwwww",
    "...wwlww........",
    "...wwlww........",
    "...wwlww........",
    "...wwlww........",
    "...wwdww........",
    "...wwdww........",
    "...ddddd........",
    "................",
    "................",
    "................",
]
SIGN_M = [
    "................",
    "................",
    "................",
    "................",
    "wwwwwwwwwwwwwwww",
] + ["LLLLLLLLLLLLLLLL"] * 15 + [
    "llllllllllllllll",
    "wwwwwwwwwwwwwwww",
] + ["................"] * 10
SIGN_R = [r[::-1] for r in SIGN_L]

# 小木牌（门旁文字的底板）：左 / 中 / 右
PLQ_L = [
    "................",
    "................",
    "................",
    "..wwwwwwwwwwwwww",
    ".wwLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wLLLLLLLLLLLLLL",
    ".wwlllllllllllll",
    "..wwwwwwwwwwwwww",
    "......wdw.......",
    "......wdw.......",
    "......ddd.......",
]
PLQ_M = [
    "................",
    "................",
    "................",
    "wwwwwwwwwwwwwwww",
] + ["LLLLLLLLLLLLLLLL"] * 7 + [
    "llllllllllllllll",
    "wwwwwwwwwwwwwwww",
    "................",
    "................",
    "................",
]
PLQ_R = [r[::-1] for r in PLQ_L]

# 小舞台幕布 / 彩旗
BUNT = [
    "................",
    "................",
    "ooo..........ooo",
    ".o.oo......oo.o.",
    ".r...oo..oo...y.",
    ".rr.y..oo..k.yy.",
    ".r..yy.b...kk.y.",
    "....y..bb..k....",
    ".......b........",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
]


def build(kenney_path):
    sh = Sheet()
    # 0: 空（保证 gid 1 是全透明图块，便于区域层使用）
    sh.add('blank', new())
    z = Image.new('RGBA', (T, T), (0x5a, 0x69, 0x88, 255))
    sh.add('zone_start', z.copy())
    sh.add('zone_entry', Image.new('RGBA', (T, T), (0x47, 0x9f, 0x4a, 255)))
    sh.add('zone_exit', Image.new('RGBA', (T, T), (0xc3, 0x4b, 0x35, 255)))
    sh.add('collide', new(), collides=True)

    # 水（3 个变体 x 4 帧）
    for v in range(3):
        for f in range(4):
            sh.add(f'water{v}_{f}', water_frame(v, f))
        if v < 2:
            sh.anim(f'water{v}_0', [f'water{v}_{f}' for f in range(4)], 420)
    # 岸线（15 形状 x 4 帧），动画浪花
    for f in range(4):
        add_ms(sh, f'shore{f}', paint_shore(f))
    for c in range(1, 15):
        sh.anim(f'shore0_{c}', [f'shore{f}_{c}' for f in range(4)], 380)
    add_ms(sh, 'grass', paint_grass)
    add_ms(sh, 'deep', paint_deep)
    add_ms(sh, 'toned', paint_tone(GRASS_D))
    add_ms(sh, 'tonel', paint_tone(GRASS_L))
    add_ms(sh, 'path', paint_path)
    add_ms(sh, 'pave', paint_pave)

    # 台地
    for n in (0, 1):
        for e in (0, 1):
            for w in (0, 1):
                sh.add(f'plat_{n}{e}{w}', plateau_top(n, e, w))
    for l in (0, 1):
        for r in (0, 1):
            sh.add(f'cliff_top_{l}{r}', cliff_face(l, r, 'top'), collides=True)
            sh.add(f'cliff_bot_{l}{r}', cliff_face(l, r, 'bot'), collides=True)
            sh.add(f'stairs_{l}{r}', stairs_tile(l, r))
    sh.add('shadow_S', shadow_tile('S'))
    sh.add('shadow_E', shadow_tile('E'))

    # 木栈道
    import itertools
    for vert in (0, 1):
        for k in range(16):
            edges = {e for i, e in enumerate('NESW') if k >> i & 1}
            sh.add(f'plank{vert}_{k}', plank_tile(vert, edges))

    # 篝火
    for f in range(3):
        sh.add(f'fire_{f}', spr_campfire(f), collides=True)
    sh.anim('fire_0', ['fire_0', 'fire_1', 'fire_2'], 220)

    for name, rows in SPR.items():
        coll = name not in ('book_open',)
        sh.add(name, spr_from(rows), collides=coll)
    for name, rows in DECO.items():
        sh.add(name, art(rows))
    sh.add_block('shelf', outline(art(SHELF)))      # shelf_0_0 上 / shelf_0_1 下
    sh.add_block('board', outline(art(BOARD, 32)))
    sh.add_block('lamp', outline(art(LAMP)))
    boat = outline(art(BOAT, 32))
    sh.add_block('boat0', boat)
    b1 = Image.new('RGBA', boat.size, (0, 0, 0, 0))
    b1.alpha_composite(boat, (0, 1))
    sh.add_block('boat1', b1)
    for x in range(2):
        for y in range(2):
            sh.anim(f'boat0_{x}_{y}', [f'boat0_{x}_{y}', f'boat1_{x}_{y}'], 700)
    sh.add_block('signl', outline(art(SIGN_L)))
    sh.add_block('signm', outline_tb(art(SIGN_M)))
    sh.add_block('signr', outline(art(SIGN_R)))
    sh.add('plq_l', outline(art(PLQ_L)))
    sh.add('plq_m', outline_tb(art(PLQ_M)))
    sh.add('plq_r', outline(art(PLQ_R)))
    sh.add('bunting', art(BUNT))

    # Kenney Tiny Town：全部 132 个图块，k_<编号>
    k = Image.open(kenney_path).convert('RGBA')
    keyed = {1, 2, 43}     # 这些图块自带草地底色，抠成透明以便叠在任意草色上
    for i in range(132):
        t = k.crop(((i % 12) * T, (i // 12) * T, (i % 12) * T + T, (i // 12) * T + T))
        if i in keyed:
            px = t.load()
            for y in range(T):
                for x in range(T):
                    if px[x, y][:3] == GRASS[:3]:
                        px[x, y] = (0, 0, 0, 0)
        sh.add(f'k_{i}', t)
    return sh


def outline_tb(im):
    """只在上下方向描边（用于可横向平铺的中段）。"""
    w, h = im.size
    src = im.load()
    out = im.copy()
    o = out.load()
    for y in range(h):
        for x in range(w):
            if src[x, y][3] == 0:
                for dy in (1, -1):
                    yy = y + dy
                    if 0 <= yy < h and src[x, yy][3] == 255:
                        o[x, y] = P['o']
                        break
    return out


if __name__ == '__main__':
    import sys
    sh = build(sys.argv[1])
    im = sh.image()
    im.save(sys.argv[2])
    print(len(sh.tiles), im.size)
