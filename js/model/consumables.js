// ══ 日用品(非护肤的消耗品:牙膏、牙线、洗发水这些)════════════════════════════════════════════
// 和护肤产品是两条线:日用品没有 role、不进今晚护肤步骤、也不进护肤安全闸 / 缺口判断。
// 存进 sk_profile1 的 profile.consumables(不新增云键,和洗澡一样挂在档案里),换设备会同步。
// 本模块只有纯函数(不 import store / 不碰 DOM),node 单测可直接 import;读写走 ui/products.js 里的 localCons*。
// 每条形状:{ id, name, note, gone(bool 用完了), low(bool 快用完了) };gone 的可以「买回来了」恢复,「删掉」才从列表里拿掉。

export const DEFAULT_CONSUMABLES = [
    { id: 'toothpaste', name: '牙膏', note: '', gone: false, low: false }
];

// 用完该买什么:只按有硬证据的标准给,不联网查(牙膏是标准日用品,证据稳定)。
// key = 默认项的 id;自定义的日用品没有专荐,只给一句通用挑选原则。
export const CONSUMABLE_PICKS = {
    toothpaste: {
        name: 'Sensodyne / Colgate 含氟牙膏（1450ppm）',
        why: '防蛀只有「含氟 ≥1450ppm」这一条有硬证据，美白、去牙结石这些宣传大多没额外好处。敏感牙选含硝酸钾或氟化亚锡的，比如 Sensodyne Rapid Relief。避开：无氟或「天然」牙膏不防蛀，木炭牙膏磨牙釉。'
    }
};

export const CONSUMABLE_GENERIC = {
    name: '',
    why: '按需补就行：挑正规牌子、别图便宜到成分不明的，用完再买新的。'
};

function normItem(c) {
    return { id: String(c && c.id || ''), name: String(c && c.name || ''), note: String(c && c.note || ''), gone: !!(c && c.gone), low: !!(c && c.low) };
}

// 从档案读出日用品列表。从没设过 = 默认只放牙膏;一旦动过(增/删/改)就是真实列表(删空的也照空返回,不再补默认)。
export function loadConsumables(profile) {
    const p = profile || {};
    if (!Array.isArray(p.consumables)) return DEFAULT_CONSUMABLES.map(c => Object.assign({}, c));
    return p.consumables.map(normItem).filter(c => c.id && c.name);
}

// 一件日用品现在什么状态:normal 在用 / low 快用完 / gone 用完了
export function consState(c) {
    if (c.gone) return 'gone';
    if (c.low) return 'low';
    return 'normal';
}

// 这件用完该买什么(有专荐给专荐,没有给通用原则);没有专荐的日用品名字留空,界面只放挑选原则
export function pickFor(id) {
    return CONSUMABLE_PICKS[id] || CONSUMABLE_GENERIC;
}