/// <reference types="@workadventure/iframe-api-typings" />

import { bootstrapExtra } from "@workadventure/scripting-api-extra";

console.info('Script started successfully');

let currentPopup: any = undefined;

// Waiting for the API to be ready
WA.onInit().then(() => {
    console.info('Scripting API ready');
    console.info('Player tags: ',WA.player.tags)

    WA.room.area.onEnter('clock').subscribe(() => {
        const today = new Date();
        const time = today.getHours() + ":" + today.getMinutes();
        currentPopup = WA.ui.openPopup("clockPopup", "It's " + time, []);
    })

    WA.room.area.onLeave('clock').subscribe(closePopup)

    // 公告牌：走进名为 "notice" 的 area 时，在 "noticePopup" 矩形处弹出该 area 的 noticeText 属性（纯前端，不依赖额外服务）
    WA.room.area.onEnter('notice').subscribe(() => {
        showNotice().catch(e => console.error(e));
    })

    WA.room.area.onLeave('notice').subscribe(closePopup)

    // The line below bootstraps the Scripting API Extra library that adds a number of advanced properties/features to WorkAdventure
    bootstrapExtra().then(() => {
        console.info('Scripting API Extra ready');
    }).catch(e => console.error(e));

}).catch(e => console.error(e));

async function showNotice(): Promise<void> {
    const map = await WA.room.getTiledMap();
    let text = "欢迎！";
    const visit = (layers: typeof map.layers): void => {
        for (const layer of layers) {
            if (layer.type === "group") {
                visit(layer.layers);
            } else if (layer.type === "objectgroup") {
                const notice = layer.objects.find((o) => o.name === "notice");
                const value = notice?.properties?.find((p) => p.name === "noticeText")?.value;
                if (typeof value === "string") {
                    text = value;
                }
            }
        }
    };
    visit(map.layers);
    closePopup();
    currentPopup = WA.ui.openPopup("noticePopup", text, [{
        label: "知道了",
        className: "primary",
        callback: () => closePopup(),
    }]);
}

function closePopup(){
    if (currentPopup !== undefined) {
        currentPopup.close();
        currentPopup = undefined;
    }
}

export {};
