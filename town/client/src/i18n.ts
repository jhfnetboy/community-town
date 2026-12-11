// 三语言界面：en / zh / th。没选过默认英文，选过存 localStorage（ct.lang）。
// 服务器发来的文字（n 通知、API 错误 message）不在这里翻，原样显示。
export type Lang = 'en' | 'zh' | 'th';
export const LANGS: readonly Lang[] = ['en', 'zh', 'th'];
export const LANG_NAMES: Record<Lang, string> = { en: 'English', zh: '中文', th: 'ไทย' };
export const LANG_KEY = 'ct.lang';
const HTML_LANG: Record<Lang, string> = { en: 'en', zh: 'zh-CN', th: 'th' };

const isLang = (x: unknown): x is Lang => x === 'en' || x === 'zh' || x === 'th';

export function getLang(): Lang {
  try {
    const v = globalThis.localStorage?.getItem(LANG_KEY);
    if (isLang(v)) return v;
  } catch { /* 读不到就用英文 */ }
  return 'en';
}
export function setLang(l: Lang): void {
  try { globalThis.localStorage?.setItem(LANG_KEY, l); } catch { /* 存不了就算了 */ }
}

type Entry = readonly [string, string, string];
const IDX: Record<Lang, 0 | 1 | 2> = { en: 0, zh: 1, th: 2 };

/** 词典：key: [English, 中文, ไทย]。三种都必须填。 */
export const DICT: Record<string, Entry> = {
  // ── 通用 ──
  'doc.title': ['Community Town', '社区小镇 Community Town', 'เมืองชุมชน Community Town'],
  'doc.desc': ['Stroll, chat, farm and trade together in the town.', '一起在小镇里散步、聊天、种菜、赶集。', 'เดินเล่น คุยกัน ปลูกผัก และแลกของด้วยกันในเมือง'],
  'common.close': ['Close', '关闭', 'ปิด'],
  'common.guest': ['Guest', '游客', 'ผู้เยี่ยมชม'],
  'common.refresh': ['Reload', '刷新', 'โหลดใหม่'],
  'common.me': ['Me', '我', 'ฉัน'],
  'lang.title': ['Language', '语言', 'ภาษา'],
  'err.request': ['Request failed ({status})', '请求失败（{status}）', 'คำขอล้มเหลว ({status})'],
  // ── 首页 / 登录 ──
  'home.title': ['Community Town', '社区小镇', 'เมืองชุมชน'],
  'home.lead': ['Stroll, chat, farm and trade together in the town.', '一起在小镇里散步、聊天、种菜、赶集。', 'เดินเล่น คุยกัน ปลูกผัก และแลกของด้วยกันในเมือง'],
  'home.loadingTowns': ['Loading towns…', '正在读取小镇列表…', 'กำลังโหลดรายชื่อเมือง…'],
  'home.noTowns': ['No towns yet.', '还没有小镇。', 'ยังไม่มีเมือง'],
  'home.townsFail': ['Could not load towns: {msg}', '小镇列表读取失败：{msg}', 'โหลดรายชื่อเมืองไม่สำเร็จ: {msg}'],
  'home.pickTown': ['Pick a town', '选一个小镇', 'เลือกเมือง'],
  'home.welcome': ['Welcome back, {name}! Pick a town below to enter.', '欢迎回来，{name}！点下面任意小镇进入。', 'ยินดีต้อนรับกลับมา {name}! แตะเมืองด้านล่างเพื่อเข้าไป'],
  'home.rename': ['Change name', '换个名字', 'เปลี่ยนชื่อ'],
  'home.nameFirst': ['Pick a name and a character first:', '先起个名字、选个角色：', 'ตั้งชื่อและเลือกตัวละครก่อน:'],
  'home.done': ['Done', '好了', 'เรียบร้อย'],
  'home.hello': ['Hello, {name}', '你好，{name}', 'สวัสดี {name}'],
  'home.nameFirstToast': ['Pick a name first.', '先起个名字再进来～', 'ตั้งชื่อก่อนเข้านะ'],
  'home.specialty': ['Specialty {crop}', '特产 {crop}', 'ของขึ้นชื่อ {crop}'],
  'home.online': ['● Online {n}', '● 在线 {n}', '● ออนไลน์ {n}'],
  'home.enter': ['Enter', '进入', 'เข้าเมือง'],
  'home.editor': ['Town editor', '小镇编辑器', 'แก้ไขเมือง'],
  'form.namePlaceholder': ['Pick a name', '给自己起个名字', 'ตั้งชื่อของคุณ'],
  'form.nameRequired': ['Please pick a name first', '先起个名字吧', 'ตั้งชื่อก่อนนะ'],
  'form.start': ['Start', '开始', 'เริ่ม'],
  'form.enterTown': ['Enter town', '进入小镇', 'เข้าเมือง'],
  'main.notFound': ['Town not found', '找不到这个小镇', 'ไม่พบเมืองนี้'],
  'main.backHome': ['Back home', '回首页', 'กลับหน้าแรก'],
  // ── 顶栏 ──
  'auth.signIn': ['🔑 Sign in', '🔑 登录', '🔑 เข้าสู่ระบบ'],
  'auth.signInTip': ['Sign in with iDoris to keep your land and bag on any device', '用 iDoris 账号登录，换设备也能找回你的地和背包', 'เข้าสู่ระบบด้วย iDoris เพื่อเก็บที่ดินและกระเป๋าไว้ใช้ได้ทุกเครื่อง'],
  'auth.signedIn': ['✓ Signed in', '✓ 已登录', '✓ เข้าสู่ระบบแล้ว'],
  'auth.signOut': ['Sign out', '退出登录', 'ออกจากระบบ'],
  'auth.cancel': ['Cancel', '取消', 'ยกเลิก'],
  'auth.haveAccount': ['Already have an iDoris account? Sign in', '已有 iDoris 账号？直接登录', 'มีบัญชี iDoris แล้ว? เข้าสู่ระบบเลย'],
  'top.goTown': ['Go to another town', '去别的小镇', 'ไปเมืองอื่น'],
  'top.goTownOpt': ['Other towns ▾', '去别的小镇 ▾', 'ไปเมืองอื่น ▾'],
  'top.home': ['Home page', '回首页', 'หน้าแรก'],
  'top.bag': ['🎒 Bag', '🎒 背包', '🎒 กระเป๋า'],
  'top.market': ['🏪 Market', '🏪 集市', '🏪 ตลาด'],
  'top.online': ['Online {n}', '在线 {n}', 'ออนไลน์ {n}'],
  'top.view3d': ['3D live view (rotatable)', '3D 实时视图（可旋转）', 'มุมมอง 3D (หมุนได้)'],
  'top.view2d': ['2D map', '2D 平面图', 'แผนที่ 2D'],
  // ── 聊天 ──
  'chat.placeholder': ['Press Enter to send…', '回车发送…', 'กด Enter เพื่อส่ง…'],
  'chat.town': ['Town', '全镇', 'ทั้งเมือง'],
  'chat.nearby': ['Nearby', '附近', 'ใกล้เคียง'],
  'chat.emote': ['Emotes', '表情', 'อีโมจิ'],
  'chat.send': ['Send', '发送', 'ส่ง'],
  // ── 地块面板 ──
  'plot.garden': ['Garden', '菜地', 'แปลงผัก'],
  'plot.lot': ['Building lot', '建房地', 'ที่ปลูกบ้าน'],
  'plot.forSaleInfo': ['For sale · {kind} {price}🪙', '待售 · {kind} {price}🪙', 'ประกาศขาย · {kind} {price}🪙'],
  'plot.buyCoin': ['Buy with coins', '用金币买', 'ซื้อด้วยเหรียญ'],
  'plot.buyWith': ['Buy with {qty} × {item}', '用 {qty} 个{item}买', 'ซื้อด้วย {item} {qty} ชิ้น'],
  'plot.someone': ['someone', '别人', 'คนอื่น'],
  'plot.ownedGarden': ['This garden belongs to {owner}.', '这是 {owner} 的菜地。', 'แปลงผักนี้เป็นของ {owner}'],
  'plot.ownedLot': ['This building lot belongs to {owner}.', '这是 {owner} 的建房地。', 'ที่ปลูกบ้านนี้เป็นของ {owner}'],
  'plot.growing': ['Growing {crop}', '种着 {crop}', 'กำลังปลูก {crop}'],
  'plot.yourLot': ['This is your building lot.', '这是你的建房地。', 'นี่คือที่ปลูกบ้านของคุณ'],
  'plot.yourLotSoon': ['This is your building lot. House building isn\'t open yet.', '这是你的建房地。盖房功能即将开放。', 'นี่คือที่ปลูกบ้านของคุณ ระบบสร้างบ้านเร็วๆ นี้'],
  'build.open': ['Build', '盖房', 'สร้างบ้าน'],
  'build.title': ['Build', '盖房', 'สร้างบ้าน'],
  'build.place': ['Place', '放', 'วาง'],
  'build.erase': ['Remove', '拆', 'รื้อ'],
  'build.empty': ['empty', '空', 'ว่าง'],
  'build.layers': ['{n} · {kind}', '{n} 层 · {kind}', '{n} ชั้น · {kind}'],
  'build.full': ['This column is full.', '这一列已经满了。', 'คอลัมน์นี้เต็มแล้ว'],
  'build.nosupport': ['Nothing can be stacked on that piece.', '这一块上面不能再放。', 'วางทับชิ้นนี้ไม่ได้'],
  'build.nothing': ['Nothing to remove here.', '这一列没有可拆的方块。', 'คอลัมน์นี้ไม่มีชิ้นให้รื้อ'],
  'build.style': ['Style', '风格', 'รูปแบบ'],
  'build.styleRandom': ['Random', '随机', 'สุ่ม'],
  'build.style.1': ['Harbour', '港湾', 'ท่าเรือ'],
  'build.style.2': ['Thatch', '茅草', 'มุงจาก'],
  'build.style.3': ['Tudor', '都铎', 'ทิวดอร์'],
  'build.style.4': ['Manor', '庄园', 'คฤหาสน์'],
  'build.style.5': ['Farm', '农庄', 'บ้านไร่'],
  'build.style.6': ['Villa', '别墅', 'วิลลา'],
  'build.kind.house': ['House', '房子', 'บ้าน'],
  'build.kind.tower': ['Tower', '塔', 'หอคอย'],
  'build.kind.wall': ['Wall', '墙', 'กำแพง'],
  'build.kind.stairs': ['Stairs', '台阶', 'บันได'],
  'build.kind.fence': ['Fence', '栅栏', 'รั้ว'],
  'build.costLine': ['{item} ×{qty} (bag {have})', '{item} ×{qty}（背包 {have}）', '{item} ×{qty} (ในกระเป๋า {have})'],
  'build.noCols': ['This lot has no columns to build on.', '这块地没有可盖的列。', 'ที่ดินนี้ไม่มีคอลัมน์ให้สร้าง'],
  'plot.yourEmpty': ['This is your empty plot. Pick a seed to sow:', '这是你的空地，选一颗种子播种：', 'นี่คือแปลงว่างของคุณ เลือกเมล็ดมาปลูก:'],
  'plot.loadingBag': ['Loading bag…', '读取背包…', 'กำลังโหลดกระเป๋า…'],
  'plot.noSeeds': ['No seeds in your bag. Buy some from the station in your bag.', '背包里没有种子。打开背包，在收购站买一些吧。', 'ในกระเป๋าไม่มีเมล็ด เปิดกระเป๋าแล้วซื้อจากจุดรับซื้อได้เลย'],
  'plot.ripe': ['Ready!', '成熟了！', 'เก็บได้แล้ว!'],
  'plot.stage': ['Growing (stage {n}/4)', '生长中（阶段 {n}/4）', 'กำลังโต (ระยะ {n}/4)'],
  'plot.harvest': ['Harvest', '收获', 'เก็บเกี่ยว'],
  'plot.secsLeft': ['About {n}s left', '还需约 {n} 秒', 'อีกประมาณ {n} วินาที'],
  // ── 地块标签（2D / 3D 地块上的字）──
  'label.shop': ['Shop', '商店', 'ร้านค้า'],
  'label.myLot': ['My lot', '我的建房地', 'ที่ปลูกบ้านของฉัน'],
  'label.myGarden': ['My garden', '我的菜地', 'แปลงผักของฉัน'],
  'label.lotSale': ['Lot {price}🪙', '建房地 {price}🪙', 'ที่ปลูกบ้าน {price}🪙'],
  'label.gardenSale': ['For sale {price}🪙', '待售 {price}🪙', 'ขาย {price}🪙'],
  // ── 头顶提示 ──
  'hint.sale': ['For sale: press Space', '待售：按空格查看', 'ประกาศขาย: กด Space เพื่อดู'],
  'hint.myLot': ['Your lot: press Space', '你的建房地：按空格查看', 'ที่ปลูกบ้านของคุณ: กด Space เพื่อดู'],
  'hint.myGarden': ['Your garden: press Space to use', '你的菜地：按空格操作', 'แปลงผักของคุณ: กด Space เพื่อจัดการ'],
  'hint.view': ['Press Space to view', '按空格查看', 'กด Space เพื่อดู'],
  // ── 背包 / 集市 ──
  'bag.title': ['🎒 Bag', '🎒 背包', '🎒 กระเป๋า'],
  'bag.loading': ['Loading…', '读取中…', 'กำลังโหลด…'],
  'bag.empty': ['Your bag is empty.', '背包是空的。', 'กระเป๋าว่างเปล่า'],
  'bag.sold': ['Sold {item} ×{qty}, got {coins} coins', '卖出 {item} ×{qty}，得到 {coins} 金币', 'ขาย {item} ×{qty} ได้ {coins} เหรียญ'],
  'bag.sell1': ['Sell 1 (+{price}🪙)', '卖 1 个（+{price}🪙）', 'ขาย 1 ชิ้น (+{price}🪙)'],
  'bag.sellAll': ['Sell all (+{total}🪙)', '全部卖（+{total}🪙）', 'ขายทั้งหมด (+{total}🪙)'],
  'bag.seeds': ['Seeds', '种子', 'เมล็ดพันธุ์'],
  'bag.materials': ['Materials', '建材', 'วัสดุก่อสร้าง'],
  'bag.unit': ['{price}🪙', '{price}🪙', '{price}🪙'],
  'bag.unitSpecial': ['{price}🪙 · Specialty', '{price}🪙 · 特产', '{price}🪙 · ของขึ้นชื่อ'],
  'bag.buy1': ['Buy 1', '买 1', 'ซื้อ 1'],
  'bag.buy5': ['Buy 5', '买 5', 'ซื้อ 5'],
  'bag.buy10': ['Buy 10', '买 10', 'ซื้อ 10'],
  'market.title': ['🏪 Market', '🏪 集市', '🏪 ตลาด'],
  'market.none': ['No offers right now.', '现在没有挂单。', 'ตอนนี้ยังไม่มีรายการ'],
  'market.post': ['Post an offer', '挂一个单', 'ลงประกาศแลก'],
  'market.give': ['Give', '给出', 'ให้'],
  'market.for': ['for', '换', 'แลกกับ'],
  'market.postBtn': ['Post', '挂单', 'ลงประกาศ'],
  'market.cancel': ['Cancel', '撤单', 'ยกเลิก'],
  'market.take': ['Accept', '接单', 'รับแลก'],
  'market.dealt': ['Deal done!', '成交！', 'แลกสำเร็จ!'],
  'market.cancelled': ['Offer cancelled', '已撤单', 'ยกเลิกแล้ว'],
  'market.fill': ['Please fill in the items and quantities', '请填写物品和数量', 'กรอกของและจำนวนด้วยนะ'],
  'market.posted': ['Offer posted', '已挂单', 'ลงประกาศแล้ว'],
  // ── 附近的人 / 音视频 ──
  'rtc.title': ['People nearby', '附近的人', 'คนใกล้เคียง'],
  'rtc.micOn': ['Unmute', '开麦', 'เปิดไมค์'],
  'rtc.micOff': ['Mute', '关麦', 'ปิดไมค์'],
  'rtc.camOn': ['Start camera', '开摄像头', 'เปิดกล้อง'],
  'rtc.camOff': ['Stop camera', '关摄像头', 'ปิดกล้อง'],
  'rtc.errMic': ['Cannot open the microphone: {msg}', '无法打开麦克风：{msg}', 'เปิดไมค์ไม่ได้: {msg}'],
  'rtc.errCam': ['Cannot open the camera: {msg}', '无法打开摄像头：{msg}', 'เปิดกล้องไม่ได้: {msg}'],
  // ── 游戏页 ──
  'game.zoomIn': ['Zoom in', '放大', 'ซูมเข้า'],
  'game.zoomOut': ['Zoom out', '缩小', 'ซูมออก'],
  'game.rotL': ['Rotate left 45°', '向左转 45°', 'หมุนซ้าย 45°'],
  'game.rotR': ['Rotate right 45°', '向右转 45°', 'หมุนขวา 45°'],
  'game.retry': ['Disconnected, reconnecting (attempt {n})…', '连接断开，正在重连（第 {n} 次）…', 'หลุดการเชื่อมต่อ กำลังต่อใหม่ (ครั้งที่ {n})…'],
  'game.connecting': ['Connecting…', '正在连接…', 'กำลังเชื่อมต่อ…'],
  'game.authExpired': ['Login expired. Reload and pick a name again.', '登录已失效，请刷新页面重新起名', 'การเข้าสู่ระบบหมดอายุ โหลดหน้าใหม่แล้วตั้งชื่ออีกครั้ง'],
  'game.noWebgl': ['This device does not support WebGL', '这台设备不支持 WebGL', 'อุปกรณ์นี้ไม่รองรับ WebGL'],
  'game.tooSlow': ['Too laggy ({fps} fps), switched back to 2D', '画面太卡（{fps} 帧/秒），已切回 2D', 'ภาพกระตุกเกินไป ({fps} เฟรม/วินาที) สลับกลับเป็น 2D แล้ว'],
  'game.no3d': ['3D view unavailable, playing in 2D: {msg}', '3D 视图不可用，用 2D 玩：{msg}', 'ใช้มุมมอง 3D ไม่ได้ เล่นแบบ 2D แทน: {msg}'],
  'game.liveHttp': ['3D data failed to load ({status})', '3D 数据加载失败（{status}）', 'โหลดข้อมูล 3D ไม่สำเร็จ ({status})'],
  'game.badLive': ['Invalid live.json format', 'live.json 格式不对', 'รูปแบบ live.json ไม่ถูกต้อง'],
  'game.going': ['Heading to a new town…', '正在前往新的小镇…', 'กำลังไปเมืองใหม่…'],
  'game.offlineNoSwitch': ['Offline debug mode: cannot switch towns', '离线调试模式：不切换小镇', 'โหมดดีบักออฟไลน์: สลับเมืองไม่ได้'],
  'game.offlineMapFail': ['Failed to load the offline map: {msg}', '离线地图加载失败：{msg}', 'โหลดแผนที่ออฟไลน์ไม่สำเร็จ: {msg}'],
  'scene.mapFail': ['Failed to load the map: {msg}', '地图加载失败：{msg}', 'โหลดแผนที่ไม่สำเร็จ: {msg}'],
  'scene.extTiles': ['The map uses external tilesets, which are not supported yet', '地图使用了外部图块集，暂不支持', 'แผนที่ใช้ชุดภาพภายนอก ยังไม่รองรับ'],
  'scene.tilesFail': ['Failed to load the tileset image', '图块集图片加载失败', 'โหลดภาพชุดไทล์ไม่สำเร็จ'],
  // ── 物品 / 作物（服务端用中文名，这里按 id 给三语言）──
  'item.coin': ['Coin', '金币', 'เหรียญ'],
  'item.fertilizer': ['Fertilizer', '肥料', 'ปุ๋ย'],
  'item.stone.granite': ['Granite', '花岗岩', 'หินแกรนิต'],
  'item.stone.marble': ['Marble', '大理石', 'หินอ่อน'],
  'item.stone.jade': ['Jade', '玉石', 'หยก'],
  'item.mat.stone': ['Stone', '石头', 'หิน'],
  'item.mat.wood': ['Wood', '木头', 'ไม้'],
  'item.mat.paper': ['Paper brick', '纸砖', 'อิฐกระดาษ'],
  'item.seed': ['{crop} seeds', '{crop}种子', 'เมล็ด{crop}'],
  'crop.tulip': ['Tulip', '郁金香', 'ทิวลิป'],
  'crop.sunflower': ['Sunflower', '向日葵', 'ทานตะวัน'],
  'crop.rose': ['Rose', '玫瑰', 'กุหลาบ'],
  'crop.strawberry': ['Strawberry', '草莓', 'สตรอว์เบอร์รี'],
  'crop.carrot': ['Carrot', '胡萝卜', 'แครอท'],
  'crop.pumpkin': ['Pumpkin', '南瓜', 'ฟักทอง'],
};

export const hasKey = (key: string): boolean => key in DICT;

/** 取翻译并替换 {name} 占位。缺当前语言 → 英文 → key 本身。 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const e = DICT[key];
  const s = (e && (e[IDX[getLang()]] || e[0])) || key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** 按当前语言设置 <html lang>、标题和描述（运行时改，index.html 里是英文兜底） */
export function applyDocLang(): void {
  document.documentElement.lang = HTML_LANG[getLang()];
  document.title = t('doc.title');
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('doc.desc'));
}
