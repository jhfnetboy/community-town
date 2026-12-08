"""可爱小岛地图生成器：输出 town.tmj（模板，含占位符）、island-demo.tmj（预览）和离线渲染 PNG。
用法: python3 gen.py <kenney tilemap_packed.png> <输出目录>
"""
import sys, os, json, math, random
from collections import deque
from PIL import Image, ImageDraw, ImageFont
import tiles as TL

W, H = 46, 34
T = 16
rnd = random.Random(20261208)

sheet = TL.build(sys.argv[1])
OUT = sys.argv[2]
os.makedirs(OUT, exist_ok=True)

# 给「关闭」图层用的自带碰撞的图块副本
def clone(newname, src, collides=True):
    sheet.add(newname, sheet.tiles[sheet.index[src]][1].copy(), collides=collides)

clone('c_fence_v_top', 'k_47'); clone('c_fence_v_mid', 'k_59'); clone('c_fence_v_bot', 'k_71')
clone('c_barrier_l', 'barrier_l'); clone('c_barrier_r', 'barrier_r'); clone('c_closed_sign', 'closed_sign')
for n in ('plq_l', 'plq_m', 'plq_r'):
    sheet.props[sheet.index[n]] = {'collides': True}

G = sheet.gid
LAYERS = {}
def layer(name):
    if name not in LAYERS:
        LAYERS[name] = [0] * (W * H)
    return LAYERS[name]
def put(lname, x, y, tname):
    if 0 <= x < W and 0 <= y < H:
        layer(lname)[y * W + x] = G(tname) if tname else 0
def get(lname, x, y):
    return layer(lname)[y * W + x]

# ------------------------------------------------------------------ 地形掩码（顶点网格）
VW, VH = W + 1, H + 1
def ell(i, j, cx, cy, rx, ry, k=0, amp=0.0, ph=0.0):
    dx, dy = (i - cx) / rx, (j - cy) / ry
    d = math.hypot(dx, dy)
    th = math.atan2(dy, dx)
    return d < 1 + amp * math.sin(k * th + ph) + 0.03 * math.sin(7 * th + ph * 2)

def is_land(i, j):
    a = ell(i, j, 23, 17.5, 15.6, 9.6, 5, 0.06, 0.8)
    a = a or ell(i, j, 15.5, 10.6, 9.6, 7.4, 3, 0.04, 2.0)       # 西北：台地
    a = a or ell(i, j, 33.5, 22.5, 6.6, 5.2, 4, 0.05, 0.3)       # 东南：篝火沙滩
    a = a or ell(i, j, 33.0, 10.5, 5.6, 4.8, 3, 0.05, 1.0)       # 东北
    a = a or ell(i, j, 9.5, 19.0, 4.2, 3.2, 3, 0.06, 1.3)         # 西：桥头
    if ell(i, j, 10.0, 26.5, 5.2, 3.4, 3, 0.08, 0.5):            # 西南海湾
        a = False
    if ell(i, j, 26.5, 5.0, 2.6, 2.6):                            # 北侧小湾
        a = False
    return a

def mask_from(fn):
    return [[bool(fn(i, j)) for i in range(VW)] for j in range(VH)]

def fix_saddles(m):
    ch = True
    while ch:
        ch = False
        for j in range(VH - 1):
            for i in range(VW - 1):
                a, b, c, d = m[j][i], m[j][i + 1], m[j + 1][i], m[j + 1][i + 1]
                if (a and d and not b and not c) or (b and c and not a and not d):
                    m[j][i] = m[j][i + 1] = m[j + 1][i] = m[j + 1][i + 1] = True
                    ch = True
    return m

land = fix_saddles(mask_from(is_land))

def near(m, i, j, r, val):
    """(i,j) 半径 r 内是否存在取值为 val 的顶点（越界按 False）。"""
    R = int(math.ceil(r))
    for dj in range(-R, R + 1):
        for di in range(-R, R + 1):
            if di * di + dj * dj <= r * r + 1e-6:
                ii, jj = i + di, j + dj
                v = m[jj][ii] if 0 <= ii < VW and 0 <= jj < VH else False
                if v == val:
                    return True
    return False

def beach_r(i, j):
    if math.hypot(i - 34, j - 23) < 7.5:
        return 2.3            # 东南大沙滩
    if j >= 22:
        return 1.5            # 南岸
    if i >= 36 or i <= 9:
        return 1.0
    return 0.0                # 北岸：草一直长到岸边（只留细沙线）

grass = fix_saddles(mask_from(lambda i, j: land[j][i] and not near(land, i, j, beach_r(i, j), False)))
for j in range(VH):
    for i in range(VW):
        if grass[j][i] and not land[j][i]:
            grass[j][i] = False
deep = mask_from(lambda i, j: not near(land, i, j, 3.3, True))
interior = mask_from(lambda i, j: grass[j][i] and not near(grass, i, j, 1.5, False))

def vnoise(i, j, s, scale):
    x, y = i / scale, j / scale
    x0, y0 = math.floor(x), math.floor(y)
    fx, fy = x - x0, y - y0
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    h = lambda a, b: TL.hsh(a, b, s)
    return (h(x0, y0) * (1 - fx) + h(x0 + 1, y0) * fx) * (1 - fy) + (h(x0, y0 + 1) * (1 - fx) + h(x0 + 1, y0 + 1) * fx) * fy

toned = fix_saddles(mask_from(lambda i, j: interior[j][i] and vnoise(i, j, 7, 3.2) > 0.55))
tonel = fix_saddles(mask_from(lambda i, j: interior[j][i] and vnoise(i, j, 19, 3.6) > 0.57 and not near(toned, i, j, 1.5, True)))

def stamp(m, pts, r):
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        n = int(max(abs(x1 - x0), abs(y1 - y0)) * 4) + 1
        for s in range(n + 1):
            x, y = x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n
            for j in range(VH):
                for i in range(VW):
                    if math.hypot(i - x, j - y) <= r:
                        m[j][i] = True

path = [[False] * VW for _ in range(VH)]
PATHS = [
    [(23.5, 22), (22.8, 24.5), (23, 28)],                       # 广场 -> 南码头
    [(28, 19.3), (31, 18.2), (34.5, 18.6), (40, 18)],           # 广场 -> 东桥
    [(20, 19.6), (16.5, 20.6), (12.5, 19.2), (7, 19)],          # 广场 -> 西桥
    [(21.5, 17.6), (20.3, 16.4), (20, 15.4)],                   # 广场 -> 台阶
    [(27.6, 17.2), (29.4, 15.2), (30.6, 11.6), (31.6, 7.5), (32, 6)],  # 广场 -> 北码头
    [(31.5, 18.4), (32.6, 20.4), (33.5, 21.6)],                 # -> 篝火
    [(13, 16.5), (13.4, 18.2), (14.4, 19.8)],                     # 西台阶 -> 西路
]
for p in PATHS:
    stamp(path, p, 0.72)
land_int = mask_from(lambda i, j: land[j][i] and not near(land, i, j, 1.0, False))
for j in range(VH):
    for i in range(VW):
        path[j][i] = path[j][i] and land_int[j][i]
# 篝火沙地
fire_c = (33.5, 22.5)
firepit = mask_from(lambda i, j: math.hypot(i - fire_c[0], (j - fire_c[1]) * 1.1) < 2.0 and land_int[j][i])
for j in range(VH):
    for i in range(VW):
        path[j][i] = path[j][i] or firepit[j][i]
path = fix_saddles(path)

pave = fix_saddles(mask_from(lambda i, j: ell(i, j, 24.5, 19.5, 4.4, 3.1, 4, 0.05, 0.4)))
for m in (toned, tonel):
    for j in range(VH):
        for i in range(VW):
            if near(path, i, j, 1.0, True) or near(pave, i, j, 1.0, True):
                m[j][i] = False
toned = fix_saddles(toned); tonel = fix_saddles(tonel)

def combo(m, x, y):
    return (1 if m[y][x] else 0) | (2 if m[y][x + 1] else 0) | (4 if m[y + 1][x] else 0) | (8 if m[y + 1][x + 1] else 0)

def ms_layer(lname, m, prefix):
    for y in range(H):
        for x in range(W):
            c = combo(m, x, y)
            if c:
                put(lname, x, y, f'{prefix}_{c}')

# 水
for y in range(H):
    for x in range(W):
        r = TL.hsh(x, y, 77)
        put('water', x, y, 'water0_0' if r < 0.22 else 'water1_0' if r < 0.40 else 'water2_0')
ms_layer('water-deep', deep, 'deep')
ms_layer('shore', land, 'shore0')
ms_layer('grass', grass, 'grass')
ms_layer('grass-dark', toned, 'toned')
ms_layer('grass-light', tonel, 'tonel')
ms_layer('path', path, 'path')
ms_layer('plaza', pave, 'pave')

blocked = [[combo(land, x, y) != 15 for x in range(W)] for y in range(H)]
occupied = set()        # 已放物件的格子（装饰避让）
def block(x, y):
    blocked[y][x] = True
    occupied.add((x, y))

# ------------------------------------------------------------------ 台地
PLAT_ROWS = {7: (12, 19), 8: (10, 21), 9: (9, 22), 10: (9, 22), 11: (9, 22), 12: (9, 22), 13: (10, 16)}
plat = set()
for y, (a, b) in PLAT_ROWS.items():
    for x in range(a, b + 1):
        plat.add((x, y))
STAIR_COLS = [(19, 13), (20, 13), (12, 14), (13, 14)]
for (x, y) in plat:
    n, e, w = (x, y - 1) not in plat, (x + 1, y) not in plat, (x - 1, y) not in plat
    put('plateau', x, y, f'plat_{int(n)}{int(e)}{int(w)}')
    for (xx, yy), flag in (((x, y - 1), n), ((x + 1, y), e), ((x - 1, y), w)):
        if flag and (xx, yy) not in plat:
            blocked[yy][xx] = True
    if e:
        put('shadow', x + 1, y, 'shadow_E')
    blocked[y][x] = False
faces = {}
for (x, y) in plat:
    if (x, y + 1) not in plat:
        faces[(x, y + 1)] = 'top'
        faces[(x, y + 2)] = 'bot'
STAIRS = set()
for (x, y) in STAIR_COLS:
    STAIRS.add((x, y)); STAIRS.add((x, y + 1))
for (x, y), part in faces.items():
    l = (x - 1, y) not in faces and (x - 1, y) not in plat
    r = (x + 1, y) not in faces and (x + 1, y) not in plat
    if (x, y) in STAIRS:
        sl = (x - 1, y) not in STAIRS
        sr = (x + 1, y) not in STAIRS
        put('plateau', x, y, f'stairs_{int(sl)}{int(sr)}')
        blocked[y][x] = False
        occupied.add((x, y))
    else:
        put('plateau', x, y, f'cliff_{part}_{int(l)}{int(r)}')
        blocked[y][x] = True
        occupied.add((x, y))
        if part == 'bot' and (x, y + 1) not in plat and (x, y + 1) not in faces:
            put('shadow', x, y + 1, 'shadow_S')

# ------------------------------------------------------------------ 物件
def obj(x, y, name, solid=True, lname='objects'):
    put(lname, x, y, name)
    occupied.add((x, y))
    if solid:
        blocked[y][x] = True

def tree(x, y, kind='g'):
    top, bot = ('k_4', 'k_16') if kind == 'g' else ('k_3', 'k_15')
    obj(x, y, bot)
    put('above', x, y - 1, top)
    occupied.add((x, y - 1))

def grove(x, y):
    """3x3 树丛（Kenney 6-8/18-20/30-32）。"""
    ids = [[6, 7, 8], [18, 19, 20], [30, 31, 32]]
    for dy in range(3):
        for dx in range(3):
            if dy == 0:
                put('above', x + dx, y, f'k_{ids[0][dx]}')
                occupied.add((x + dx, y))
            else:
                obj(x + dx, y + dy, f'k_{ids[dy][dx]}')

def house(x, y, roof, wall):
    r = {'grey': ([48, 49, 50], [60, 63, 62]), 'red': ([52, 53, 54], [64, 67, 66])}[roof]
    w = {'wood': [72, 85, 75], 'stone': [76, 89, 79]}[wall]
    for dx in range(3):
        obj(x + dx, y, f'k_{r[0][dx]}')
        obj(x + dx, y + 1, f'k_{r[1][dx]}')
        obj(x + dx, y + 2, f'k_{w[dx]}')

# 广场：水井 + 镇名招牌 + 路灯
obj(24, 18, 'k_104'); put('above', 24, 17, 'k_92'); occupied.add((24, 17))
SIGN_X0, SIGN_W, SIGN_Y = 23, 5, 15
for dx in range(SIGN_W):
    part = 'signl' if dx == 0 else 'signr' if dx == SIGN_W - 1 else 'signm'
    obj(SIGN_X0 + dx, SIGN_Y - 1, f'{part}_0_0')
    obj(SIGN_X0 + dx, SIGN_Y, f'{part}_0_1')
def lamp(x, y):
    obj(x, y, 'lamp_0_1'); put('above', x, y - 1, 'lamp_0_0'); occupied.add((x, y - 1))
lamp(20, 22); lamp(29, 22); lamp(29, 17)

# 公告板（广场西侧）
BX, BY = 18, 17
for dx in range(2):
    obj(BX + dx, BY - 1, f'board_{dx}_0')
    obj(BX + dx, BY, f'board_{dx}_1')

# 学习角（台地上）
for x in (10, 11, 12, 14, 15):
    obj(x, 9, 'shelf_0_1'); put('above', x, 8, 'shelf_0_0'); occupied.add((x, 8))
for tx in (10, 14):
    obj(tx, 11, 'table_l'); obj(tx + 1, 11, 'table_r')
    obj(tx, 12, 'stool', solid=False); obj(tx + 1, 12, 'stool', solid=False)
    obj(tx + 1, 10, 'stool', solid=False)
put('above', 10, 11, 'book_open'); put('above', 15, 11, 'book_open')
house(19, 8, 'grey', 'wood')
obj(18, 10, 'k_107'); lamp(22, 11)
tree(17, 8, 'a')

# 东北小屋
house(34, 9, 'red', 'stone')
obj(37, 11, 'k_94'); obj(33, 11, 'k_131')

# 广场边的原木凳
obj(21, 20, 'k_106'); obj(28, 20, 'k_106')

# 篝火区
obj(33, 22, 'fire_0')
for (x, y) in ((31, 22), (35, 22)):
    obj(x, y, 'stool')
for (x, y) in ((32, 24), (34, 24), (32, 21), (34, 21)):
    obj(x, y, 'k_106')

# 台地背后的林带 + 台地外沿的树篱（遮住不可走的一圈）+ 零散树
def can(x, y, ring=False):
    return (0 <= x < W and 0 <= y < H and combo(grass, x, y) == 15 and combo(path, x, y) == 0
            and combo(pave, x, y) == 0 and (x, y) not in occupied and (ring or not blocked[y][x]))
for (x, y) in ((10, 4), (13, 4), (16, 4), (19, 4)):
    grove(x, y)
ring = sorted({(x + dx, y + dy) for (x, y) in plat for dx, dy in ((1, 0), (-1, 0), (0, -1))} - plat)
for (x, y) in ring:
    if can(x, y, True):
        r = rnd.random()
        if r < 0.35 and can(x, y - 1, True) or (r < 0.35 and (x, y - 1) not in plat and (x, y - 1) not in occupied):
            tree(x, y, 'g' if rnd.random() < 0.7 else 'a')
        elif r < 0.75:
            obj(x, y, rnd.choice(['k_5', 'k_28', 'k_5']))
        elif r < 0.85:
            obj(x, y, 'rock1')
for (x, y, k) in ((24, 12, 'a'), (25, 9, 'g'), (38, 15, 'g'), (17, 24, 'a'), (28, 23, 'g'), (26, 13, 'g'),
                  (9, 16, 'a'), (19, 25, 'g'), (36, 15, 'g'), (15, 17, 'g'), (27, 23, 'a'), (16, 16, 'a'),
                  (21, 24, 'a'), (32, 14, 'g'), (38, 9, 'a'), (29, 8, 'g'), (10, 17, 'g'), (25, 25, 'g'),
                  (11, 22, 'g'), (12, 23, 'a'), (14, 22, 'g'), (9, 21, 'g'), (33, 15, 'a'), (37, 13, 'g'),
                  (35, 14, 'g'), (28, 11, 'a'), (27, 8, 'g'), (37, 21, 'g'), (30, 25, 'g'), (16, 23, 'g'),
                  (25, 7, 'g'), (33, 16, 'g')):
    if can(x, y) and (x, y - 1) not in occupied:
        tree(x, y, k)
    else:
        print('树放不下', x, y)
for (x, y) in ((36, 12), (26, 24), (13, 21), (8, 14), (31, 13)):
    if can(x, y):
        obj(x, y, 'k_29', solid=False, lname='deco')
# 小屋旁的栅栏
for (x, y, t) in ((37, 12, 'k_80'), (38, 12, 'k_82'), (23, 13, 'k_80'), (24, 13, 'k_82')):
    if can(x, y):
        obj(x, y, t)

# ------------------------------------------------------------------ 四个门
DOORS = {}
def tile_land(x, y):
    return 0 <= x < W and 0 <= y < H and combo(land, x, y) == 15

def make_door(n, lanes, door_pos, d, plaque_at):
    """lanes: 垂直于前进方向的两个坐标；door_pos: 出口所在的行/列；d: 朝外方向 (dx,dy)。"""
    dx, dy = d
    vert = dx == 0
    cells = lambda p: [(l, p) for l in lanes] if vert else [(p, l) for l in lanes]
    step = dy if vert else dx
    # 从出口往岛内铺木板，直到两条车道都踩在陆地上（再多压一格）
    p = door_pos
    planks = []
    while True:
        cs = cells(p)
        planks.append(p)
        if all(tile_land(x, y) for (x, y) in cs):
            break
        p -= step
    for p in planks:
        for k, (x, y) in enumerate(cells(p)):
            edges = 0
            if vert:
                edges |= 8 if k == 0 else 2                 # W / E
                if p == door_pos:
                    edges |= (4 if dy > 0 else 1)           # 末端
            else:
                edges |= 1 if k == 0 else 4                 # N / S
                if p == door_pos:
                    edges |= (2 if dx > 0 else 8)
            put('dock', x, y, f'plank{1 if vert else 0}_{edges}')
            blocked[y][x] = False
            occupied.add((x, y))
    exit_cells = cells(door_pos)
    entry_cells = cells(door_pos - step)
    for (x, y) in exit_cells:
        put(f'door-{n}', x, y, 'zone_exit')
    for (x, y) in entry_cells:
        put(f'entry-{n}', x, y, 'zone_entry')
    op, cl = f'door-{n}-open', f'door-{n}-closed'
    layer(op); layer(cl)
    if vert:
        # 码头：开通=尽头停着小帆船
        by = door_pos + 1 if dy > 0 else door_pos - 2
        for bx in range(2):
            for byy in range(2):
                put(op, lanes[0] + bx, by + byy, f'boat0_{bx}_{byy}')
        put(cl, exit_cells[0][0], exit_cells[0][1], 'c_barrier_l')
        put(cl, exit_cells[1][0], exit_cells[1][1], 'c_barrier_r')
    else:
        # 桥：开通=木桥一直伸到地图边缘
        q = door_pos
        while 0 <= q < W:
            for k, (x, y) in enumerate(cells(q)):
                put(op, x, y, f'plank0_{1 if k == 0 else 4}')
            q += step
        put(cl, exit_cells[0][0], exit_cells[0][1], 'c_fence_v_top')
        put(cl, exit_cells[1][0], exit_cells[1][1], 'c_fence_v_bot')
    # 门牌：开通时显示木牌（文字对象压在上面），关闭时显示「未开通」牌
    px, py = plaque_at
    for i, nm in enumerate(('plq_l', 'plq_m', 'plq_m', 'plq_r')):
        put(op, px + i, py, nm)
        occupied.add((px + i, py))
    put(cl, px + 1, py, 'c_closed_sign')
    DOORS[n] = dict(exit=exit_cells, entry=entry_cells, plaque=(px, py), planks=[c for p in planks for c in cells(p)],
                    dir={(0, 1): '南', (1, 0): '东', (0, -1): '北', (-1, 0): '西'}[d],
                    kind='码头' if vert else '木桥')

make_door(1, (22, 23), 30, (0, 1), (24, 27))
make_door(2, (17, 18), 42, (1, 0), (37, 16))
make_door(3, (31, 32), 3, (0, -1), (33, 6))
make_door(4, (18, 19), 3, (-1, 0), (6, 16))

# 出生点
START = [(23, 20), (24, 20), (25, 20), (23, 21), (24, 21), (25, 21)]
for (x, y) in START:
    put('start', x, y, 'zone_start')

# ------------------------------------------------------------------ 成簇装饰
def tile_all(m, x, y):
    return combo(m, x, y) == 15
def tile_any(m, x, y):
    return combo(m, x, y) != 0
def free_grass(x, y):
    if not (0 <= x < W and 0 <= y < H):
        return False
    return ((tile_all(grass, x, y) or (x, y) in plat) and not tile_any(path, x, y) and not tile_any(pave, x, y)
            and (x, y) not in occupied and not blocked[y][x] and (x, y) not in faces)

def near_feature(x, y):
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            xx, yy = x + dx, y + dy
            if 0 <= xx < W and 0 <= yy < H:
                if tile_any(path, xx, yy) or tile_any(pave, xx, yy) or get('objects', xx, yy):
                    return True
    return False

cands = [(x, y) for y in range(H) for x in range(W) if free_grass(x, y) and near_feature(x, y)]
rnd.shuffle(cands)
clusters = 0
for (cx, cy) in cands:
    if clusters >= 34:
        break
    if any(abs(cx - a) + abs(cy - b) < 4 for (a, b) in getattr(sys.modules[__name__], '_cc', [])):
        continue
    sys.modules[__name__].__dict__.setdefault('_cc', []).append((cx, cy))
    clusters += 1
    kind = rnd.choice(['flower_w', 'flower_p', 'flower_y'])
    spots = [(cx + dx, cy + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)]
    rnd.shuffle(spots)
    k = 0
    for (x, y) in spots:
        if not free_grass(x, y):
            continue
        r = rnd.random()
        if k == 0 and r < 0.30 and not any(abs(x - a) <= 2 and abs(y - b) <= 2 for d in DOORS.values() for (a, b) in d['planks']):
            obj(x, y, rnd.choice(['k_5', 'rock1', 'k_28']))
        elif r < 0.75:
            obj(x, y, kind, solid=False, lname='deco')
        elif r < 0.9:
            obj(x, y, rnd.choice(['tuft1', 'tuft2']), solid=False, lname='deco')
        k += 1
        if k >= rnd.randint(3, 5):
            break
# 稀疏的草丛点缀
for y in range(H):
    for x in range(W):
        if free_grass(x, y) and rnd.random() < 0.07:
            obj(x, y, rnd.choice(['tuft1', 'tuft2', 'tuft1', 'k_1']), solid=False, lname='deco')
# 沙滩：贝壳、石头；水里的礁石
for y in range(H):
    for x in range(W):
        if tile_land(x, y) and combo(grass, x, y) == 0 and (x, y) not in occupied:
            r = rnd.random()
            if r < 0.06:
                obj(x, y, 'shell', solid=False, lname='deco')
            elif r < 0.085:
                obj(x, y, 'rock2', solid=False, lname='deco')
        elif combo(land, x, y) == 0 and combo(deep, x, y) == 0 and (x, y) not in occupied and rnd.random() < 0.035:
            put('deco', x, y, 'rock_water')
# 台地踏脚石：台阶 -> 学习角 / 小屋
for (x, y) in ((19, 12), (18, 12), (17, 12), (16, 12), (20, 11), (13, 13), (13, 12)):
    if (x, y) not in occupied:
        put('deco', x, y, 'k_43')

# ------------------------------------------------------------------ 碰撞层 + 连通性检查
for n, d in DOORS.items():
    for (x, y) in d['exit'] + d['entry']:
        assert not blocked[y][x]
for y in range(H):
    for x in range(W):
        if blocked[y][x]:
            put('collisions', x, y, 'collide')

def reach(extra_block=()):
    seen = {START[0]}
    q = deque([START[0]])
    while q:
        x, y = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            xx, yy = x + dx, y + dy
            if 0 <= xx < W and 0 <= yy < H and not blocked[yy][xx] and (xx, yy) not in seen and (xx, yy) not in extra_block:
                seen.add((xx, yy)); q.append((xx, yy))
    return seen
R = reach()
POI = {'公告板前': (18, 18), '学习角': (12, 12), '篝火旁': (33, 23), '北屋门口': (35, 12), '图书小屋门口': (20, 11)}
for n, d in DOORS.items():
    for c in d['exit'] + d['entry']:
        POI[f'door-{n} {c}'] = c
ok = True
for k, c in POI.items():
    if c not in R:
        print('!! 不可达:', k, c); ok = False
for n, d in DOORS.items():
    Rc = reach(extra_block=set(d['exit']))
    assert not any(c in Rc for c in d['exit'])
print('连通性检查', '通过' if ok else '失败', '可走格数', len(R))

# ------------------------------------------------------------------ 对象层
OBJ = []
_oid = [1]
def add_obj(**kw):
    o = dict(id=_oid[0], name='', type='', rotation=0, visible=True, x=0, y=0, width=0, height=0)
    o.update(kw)
    _oid[0] += 1
    OBJ.append(o)
    return o
def props(**kw):
    out = []
    for k, v in kw.items():
        t = 'bool' if isinstance(v, bool) else 'int' if isinstance(v, int) else 'string'
        out.append(dict(name=k, type=t, value=v))
    return out
def text(x, y, w, h, s, size, color='#4a2d33', bold=True):
    return add_obj(x=x, y=y, width=w, height=h,
                   text=dict(text=s, pixelsize=size, color=color, bold=bold, halign='left', valign='top', wrap=True),
                   properties=[{'name': 'font-family', 'type': 'string',
                                'value': '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif'}])

# 镇名招牌文字
text(SIGN_X0 * 32 + 22, (SIGN_Y - 1) * 32 + 14, SIGN_W * 32 - 44, 26, '{{town_name}}', 20)
# 欢迎语：进入广场触发
add_obj(name='welcome', type='area', x=20 * 32, y=17 * 32, width=9 * 32, height=6 * 32,
        properties=props(welcomeText='{{welcome}}'))
add_obj(name='welcomePopup', x=21 * 32 + 16, y=16 * 32 + 8, width=6 * 32, height=48)
# 公告板
add_obj(name='notice', type='area', x=17 * 32, y=18 * 32, width=4 * 32, height=2 * 32,
        properties=props(noticeText='{{notice}}'))
add_obj(name='noticePopup', x=15 * 32 + 16, y=11 * 32 + 16, width=7 * 32, height=48)
# 学习角
add_obj(name='learning', type='area', x=10 * 32, y=10 * 32, width=7 * 32, height=3 * 32,
        properties=props(openWebsite='{{learning_url}}', openWebsiteWidth=50, openWebsiteClosable=True,
                         openWebsiteTrigger='onaction', openWebsiteTriggerMessage='按空格键打开学习角'))
# 门牌文字
for n, d in DOORS.items():
    px, py = d['plaque']
    text(px * 32 + 12, py * 32 + 9, 4 * 32 - 24, 16, '{{door_%d_label}}' % n, 12)

# ------------------------------------------------------------------ 组装 tmj
ORDER_BELOW = ['start'] + [f'entry-{n}' for n in DOORS] + [f'door-{n}' for n in DOORS] + \
    ['water', 'water-deep', 'shore', 'grass', 'grass-dark', 'grass-light', 'path', 'plaza', 'plateau', 'shadow',
     'deco', 'dock', 'objects'] + [x for n in DOORS for x in (f'door-{n}-closed', f'door-{n}-open')] + ['collisions']
ORDER_ABOVE = ['above']

def build_map(tileset_image, script):
    layers = []
    lid = 1
    def tl(name):
        nonlocal lid
        l = dict(id=lid, name=name, type='tilelayer', x=0, y=0, width=W, height=H, opacity=1, visible=True,
                 data=list(layer(name)))
        lid += 1
        m = None
        if name.startswith('entry-'):
            l['properties'] = props(startLayer=True)
        elif name.startswith('door-') and name.count('-') == 1:
            l['properties'] = props(exitUrl='{{door_%s_url}}' % name.split('-')[1])
        elif name.endswith('-open'):
            l['visible'] = False
        layers.append(l)
    for n in ORDER_BELOW:
        tl(n)
    layers.append(dict(id=lid, name='floorLayer', type='objectgroup', draworder='topdown', x=0, y=0, opacity=1,
                       visible=True, objects=OBJ))
    lid += 1
    for n in ORDER_ABOVE:
        tl(n)
    im_w, im_h = TL.COLS * 32, ((len(sheet.tiles) + TL.COLS - 1) // TL.COLS) * 32
    tiles_meta = []
    for i in range(len(sheet.tiles)):
        e = {'id': i}
        if i in sheet.props:
            e['properties'] = props(**sheet.props[i])
        if i in sheet.anims:
            e['animation'] = [dict(tileid=sheet.index[f], duration=dur) for f, dur in sheet.anims[i]]
        if len(e) > 1:
            tiles_meta.append(e)
    ts = dict(firstgid=1, name='island', image=tileset_image, imagewidth=im_w, imageheight=im_h, columns=TL.COLS,
              tilecount=len(sheet.tiles), tilewidth=32, tileheight=32, margin=0, spacing=0, tiles=tiles_meta,
              properties=props(tilesetCopyright='Kenney Tiny Town (CC0, www.kenney.nl) + 自绘图块 (CC0)'))
    mp = [
        dict(name='mapCopyright', type='string',
             value='地图与自绘图块：CC0 1.0。部分图块来自 Kenney「Tiny Town」(www.kenney.nl)，CC0 1.0。'),
        dict(name='mapDescription', type='string', value='可爱小岛：社区小镇模板'),
        dict(name='mapName', type='string', value='{{town_name}}'),
    ]
    if script:
        mp.append(dict(name='script', type='string', value=script))
    return dict(type='map', version='1.10', tiledversion='1.11.2', orientation='orthogonal', renderorder='right-down',
                infinite=False, compressionlevel=-1, width=W, height=H, tilewidth=32, tileheight=32,
                nextlayerid=lid, nextobjectid=_oid[0], layers=layers, tilesets=[ts], properties=mp)

def dump(m, path):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(m, f, ensure_ascii=False, separators=(',', ':'))

tmpl = build_map('tiles/island.png', 'script.js')
dump(tmpl, os.path.join(OUT, 'town.tmj'))
sheet.image().save(os.path.join(OUT, 'island.png'))

# ---- 预览：与生成器相同的「文本替换 + 切换可见性」流程 ----
def fill(tmj_text, values, open_doors):
    for k, v in values.items():
        tmj_text = tmj_text.replace('{{%s}}' % k, json.dumps(v, ensure_ascii=False)[1:-1])
    m = json.loads(tmj_text)
    for l in m['layers']:
        for n in range(1, 5):
            if l['name'] == f'door-{n}-open':
                l['visible'] = n in open_doors
            if l['name'] == f'door-{n}-closed':
                l['visible'] = n not in open_doors
    return m

DEMO = dict(town_name='晨光小岛', notice='本周六晚 8 点，篝火旁读书分享会。\n新朋友请先去学习角看看入门资料。',
            welcome='欢迎来到晨光小岛！', learning_url='https://zh.wikipedia.org/wiki/Wikipedia:%E9%A6%96%E9%A1%B5',
            door_1_url='town-a.tmj#from-town-b', door_1_label='去 学习小镇',
            door_2_url='', door_2_label='', door_3_url='', door_3_label='', door_4_url='', door_4_label='')
demo = fill(json.dumps(tmpl, ensure_ascii=False), DEMO, {1})
for p in demo['properties']:
    if p['name'] == 'script':
        p['value'] = 'src/island.js'
demo['tilesets'][0]['image'] = 'tilesets/island.png'
dump(demo, os.path.join(OUT, 'island-demo.tmj'))
# 原样模板目录的两份实测副本：只替换文本 + 只切 visible（不删层）
raw = fill(json.dumps(tmpl, ensure_ascii=False), DEMO, {1})
dump(raw, os.path.join(OUT, 'raw-script.tmj'))
raw2 = json.loads(json.dumps(raw))
raw2['properties'] = [p for p in raw2['properties'] if p['name'] != 'script']
dump(raw2, os.path.join(OUT, 'raw-noscript.tmj'))

info = dict(width=W, height=H, start=START, doors=DOORS)
with open(os.path.join(OUT, 'info.json'), 'w') as f:
    json.dump(info, f, ensure_ascii=False, indent=1)

# ------------------------------------------------------------------ 离线渲染
def render(m, path, frame=0, debug=False):
    img = sheet.image()
    cols = TL.COLS
    def tile_img(gid):
        i = gid - 1
        if i in sheet.anims:
            fr = sheet.anims[i]
            i = sheet.index[fr[frame % len(fr)][0]]
        return img.crop(((i % cols) * 32, (i // cols) * 32, (i % cols) * 32 + 32, (i // cols) * 32 + 32))
    cache = {}
    out = Image.new('RGBA', (W * 32, H * 32), (0, 0, 0, 255))
    texts = []
    for l in m['layers']:
        if not l.get('visible', True):
            continue
        if l['type'] == 'tilelayer':
            for i, g in enumerate(l['data']):
                if g:
                    if g not in cache:
                        cache[g] = tile_img(g)
                    out.alpha_composite(cache[g], ((i % W) * 32, (i // W) * 32))
        else:
            texts += [o for o in l['objects'] if 'text' in o]
    d = ImageDraw.Draw(out)
    for o in texts:
        t = o['text']
        try:
            font = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', t['pixelsize'])
        except Exception:
            font = ImageFont.load_default()
        bb = d.textbbox((0, 0), t['text'], font=font)
        d.text((o['x'], o['y']), t['text'], fill=t['color'], font=font)
    if debug:
        ov = Image.new('RGBA', out.size, (0, 0, 0, 0))
        dd = ImageDraw.Draw(ov)
        for y in range(H):
            for x in range(W):
                if blocked[y][x]:
                    dd.rectangle([x * 32, y * 32, x * 32 + 31, y * 32 + 31], fill=(255, 0, 0, 70))
        for x in range(0, W, 5):
            dd.text((x * 32 + 2, 2), str(x), fill=(255, 255, 0, 255))
        for y in range(0, H, 5):
            dd.text((2, y * 32 + 2), str(y), fill=(255, 255, 0, 255))
        out.alpha_composite(ov)
    out.convert('RGB').save(path)

render(demo, os.path.join(OUT, 'render-demo.png'))
render(demo, os.path.join(OUT, 'render-debug.png'), debug=True)
print('tiles', len(sheet.tiles), 'doors', {n: (d['exit'], d['entry']) for n, d in DOORS.items()})
