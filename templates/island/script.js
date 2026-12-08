// 可爱小岛模板的地图脚本（纯 JS，无依赖，无需构建）。WorkAdventure 会先注入 iframe_api.js，所以可以直接用全局 WA。
// 功能：
//   1. 走进 notice 区域弹出公告（文字取自该区域的 noticeText 属性）
//   2. 进入 welcome 区域（广场，含出生时）弹出欢迎语（welcomeText 属性），几秒后自动收起
//   3. 兜底：WorkAdventure 里「Tiled 中隐藏的图层」碰撞仍然生效，
//      所以把 visible=false 的 door-N-open / door-N-closed 图层用 WA.room.hideLayer 再隐藏一次，使其碰撞失效。
WA.onInit().then(async function () {
    var map = await WA.room.getTiledMap();
    var areas = {};
    var hidden = [];
    (function walk(layers) {
        for (var i = 0; i < layers.length; i++) {
            var l = layers[i];
            if (l.type === "group") { walk(l.layers || []); continue; }
            if (l.type === "tilelayer" && l.visible === false && /^door-\d+-(open|closed)$/.test(l.name)) {
                hidden.push(l.name);
            }
            if (l.type === "objectgroup") {
                for (var j = 0; j < l.objects.length; j++) {
                    var o = l.objects[j];
                    if (!o.name) continue;
                    var p = { _rect: [o.x, o.y, o.width, o.height] };
                    (o.properties || []).forEach(function (q) { p[q.name] = q.value; });
                    areas[o.name] = p;
                }
            }
        }
    })(map.layers);

    hidden.forEach(function (name) { WA.room.hideLayer(name); });

    var popup = null;
    var timer = null;
    function close() {
        if (timer) { clearTimeout(timer); timer = null; }
        if (popup) { popup.close(); popup = null; }
    }
    function show(target, text, autoCloseMs) {
        close();
        if (typeof text !== "string" || text.trim() === "") return;
        popup = WA.ui.openPopup(target, text, [{ label: "知道了", className: "primary", callback: close }]);
        if (autoCloseMs) timer = setTimeout(close, autoCloseMs);
    }

    var welcomed = false;
    function welcome() {
        if (welcomed) return;          // 欢迎语每次进图只弹一次
        welcomed = true;
        show("welcomePopup", (areas.welcome || {}).welcomeText, 8000);
    }
    // 出生在广场里时，脚本就绪的瞬间画面还没准备好，立刻弹的窗会丢（v1.35.3 实测），
    // 所以统一延迟一小会儿再订阅/补判当前位置。
    setTimeout(async function () {
        WA.room.area.onEnter("welcome").subscribe(welcome);
        try {
            var pos = await WA.player.getPosition();
            var r = (areas.welcome || {})._rect;
            if (r && pos.x >= r[0] && pos.x <= r[0] + r[2] && pos.y >= r[1] && pos.y <= r[1] + r[3]) welcome();
        } catch (e) { console.warn(e); }
    }, 1500);
    WA.room.area.onEnter("notice").subscribe(function () {
        show("noticePopup", (areas.notice || {}).noticeText, 0);
    });
    WA.room.area.onLeave("notice").subscribe(close);
}).catch(function (e) { console.error(e); });
