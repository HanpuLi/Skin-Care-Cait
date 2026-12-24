// ══ 产品 ══════════════════════════════════════════════════════════════════════════════
// 多页(DESIGN §3):#/products 首页 = 顶上「拍产品 / 手动添加」→ 认出来的几件(每件确认才入库,入库后能撤销)→ 一行「要不要买」(→ 二级页,带一句现状)
//   → 货架(按角色排,一行一件,是链接:状态点、开封几周、保质期)→ 不要了的 / 空瓶记录(折叠,放最下面:不是主事,恢复 / 买回来了要在货架旁边做)。
//   #/products/shop = 要不要买新的(顾问在后台判断;离线退回 engine/needs);#/products/item/<id> = 单个产品(状态、为什么、用完 / 快用完 / 不要了 / 编辑)。
//   编辑仍是弹层(openEditSheet:自成一体的小任务),折叠区里有「怎么排」四项,写回 p.schedule。
// 【要紧】「用完了 / 买回来了 / 快用完了」只走 ai/apply.js 的 localMarkRunOut / localUnGone / localToggleLow
//    (它们会让方案重出一版,并触发「要不要买」重判);添加 / 编辑 / 不要了 / 恢复 / 写成分特性走下面那组 local*(同样的两件事)。
// 【要紧 · 要不要买】只在本机操作后防抖触发(onShopLocalChange 的监听方就在这里);同步来的 / 方案自动重出 / 第一次打开都不调,
//    签名对不上只标「货架变了,结果可能过时」;没结果给「让顾问判断」;顾问用不了 → engine/needs 的离线清单。
//    结果按账号存本机 sk_ai_shop1(LOCAL_KEYS.aiShop),不进 CLOUD_KEYS。
//    买哪一类仍由方案缺口和安全闸定;类里不设预算、不限品牌,英国能买到的线上线下都算,顾问只按好坏排前 3~5 名(Cait 11/10 定;11/11 定不查中国渠道。规则写在后端 SHOP_SYS),
//    这里照名次画出来,每一环带一句排序依据。
import { K, LOCAL_KEYS } from '../store.js';
import { esc, ico, openSheet, closeSheet, hasSheet, toast, sysAlert } from './sheets.js';
import { MAX_SHOTS, readShots, addedText, onFiles, newShot, shotsHtml } from './shots.js';
import { shelfSeeded, DEFAULT_PD, ROLE_LABEL, ROLE_ORDER, TRAIT_DEFS, TRAIT_MAP, cleanTraits, traitsOf, hasTrait, statusOf, isSchedActive,
         normalStatusOf, normalizeStatuses, weeksOpen, prodUsageCount, emptyLogRows, visNotes, capsOf, ESSENTIAL_CAPS, ROLE_MAP, inferRole } from '../model/products.js';
import { updateProfile } from '../model/profile.js';
import { DEFAULT_CONSUMABLES, loadConsumables, consState, pickFor } from '../model/consumables.js';
import { syncRegimen } from '../model/regimen.js';
import { localMarkRunOut, localUnGone, localUndoRunOut, localToggleLow, onShopLocalChange, shopLocalChange, shopSig } from '../ai/apply.js';
import { buildSkincareContext } from '../ai/context.js';
import { shopItems, gapsIfGone, pickReplacement } from '../engine/needs.js';
import { restedNow, includedNow, introNightsLeft, regimenRules } from '../engine/rules.js';
import { safetyGate, gateBlocks } from '../engine/gate.js';
import { isExcluded } from '../engine/util.js';
import { mdOf } from '../clock.js';
import { askAdvisor, probeOnce, dataNoticeSeen } from './advisor.js';
import { navRow } from './settings.js';

export const id = 'products';
export const title = '产品';

// ══ 货架写入 ══════════════════════════════════════════════════════════════════════════
// 【整合时搬家】这一组是「本机操作入口」:改 sk_proddefs1 / sk_prods1 / sk_popen1 / 档案 → 方案 force 重出一版 → shopLocalChange。
//   纯写盘的那半该进 model/products.js,包装那半该进 ai/apply.js(和 localMarkRunOut 一排)。P2 不许动共享文件,先放这里;
//   数据形状和 v1 逐字一样(新产品 id = custom_<时间>、statuses active/paused、不要了 = hidden + dropped{at, why})。
export const ADD_ROLES = [['cleanse', '洁面'], ['precleanse', '卸妆'], ['acid', '刷酸'], ['retinol', '维 A'], ['serum', '精华'], ['moist', '保湿'],
    ['repair', '修护'], ['spf', '防晒'], ['eye', '眼部'], ['mask', '面膜'], ['oil', '面油'], ['soothe', '舒缓面膜']];
export const ROLE_SHORT = { precleanse: '卸妆', cleanse: '洁面', acid: '刷酸', mask: '面膜', soothe: '舒缓', retinol: '维 A', serum: '精华', oil: '面油', eye: '眼部', moist: '保湿', repair: '修护', spf: '防晒' };
// 顾问读成分标回来的角色是中文
export const ROLE_FROM_CN = { '洁面': 'cleanse', '卸妆': 'precleanse', '去角质': 'acid', '刷酸': 'acid', '精华': 'serum', '眼部': 'eye', '修护': 'repair', '防晒': 'spf', '面膜': 'mask', '保湿': 'moist', '舒缓': 'soothe', '面油': 'oil', '维A': 'retinol', '维 A': 'retinol' };
export function defaultScheduleFor(role) {
    const base = { time: ['pm'], maxPerWeek: 1, minDaysBetween: 0, preferShowerNight: false, avoidShaveDay: false, avoidAcid: false, avoidRetinol: false, enableAutoSchedule: false };
    if (role === 'acid') return Object.assign(base, { type: 'acid', minDaysBetween: 2, avoidShaveDay: true, avoidAcid: true, avoidRetinol: true, enableAutoSchedule: true });
    if (role === 'mask') return Object.assign(base, { type: 'mask', minDaysBetween: 6, avoidShaveDay: true, avoidAcid: true, enableAutoSchedule: true });
    if (role === 'retinol') return Object.assign(base, { type: 'retinol', minDaysBetween: 3, avoidShaveDay: true, avoidAcid: true, enableAutoSchedule: true });
    if (role === 'spf') return Object.assign(base, { type: 'daily', time: ['am'], maxPerWeek: 0 });
    return Object.assign(base, { type: 'base', maxPerWeek: 0, time: ['eye', 'moist', 'serum', 'cleanse'].indexOf(role) >= 0 ? ['am', 'pm'] : ['pm'] });
}
// 「怎么排」的取值就是 schedule.type 的真实取值(v1 showProdModal 同一组):前三种由引擎自动排到哪几晚,base 每晚固定出现,daily / none 不进晚间排班
export const SCHED_TYPES = [['acid', '刷酸'], ['retinol', '维 A'], ['mask', '面膜'], ['base', '每晚固定'], ['daily', '日常'], ['none', '不排']];
const AUTO_TYPES = ['acid', 'mask', 'retinol'];
// 把编辑里改的排法(patch = {type, time[], maxPerWeek, minDaysBetween},都可缺)套到一份 schedule 上。
//   换了「怎么排」:避开刮胡 / 刷酸 / 维 A 夜和自动排这几个开关跟着新类型的默认走(酸 / 面膜 / 维 A 要开自动排才会被排);没换类型就一个开关都不碰
function applySchedulePatch(cur, patch) {
    const s = Object.assign({}, cur), q = patch || {};
    if (q.type && SCHED_TYPES.some(x => x[0] === q.type) && q.type !== s.type) {
        const d = defaultScheduleFor(AUTO_TYPES.indexOf(q.type) >= 0 ? q.type : 'moist');
        ['avoidShaveDay', 'avoidAcid', 'avoidRetinol', 'enableAutoSchedule'].forEach(k => { s[k] = d[k]; });
        s.type = q.type;
    }
    if (Array.isArray(q.time)) { const t = ['am', 'pm'].filter(x => q.time.indexOf(x) >= 0); if (t.length) s.time = t; }
    if (q.maxPerWeek !== undefined && isFinite(+q.maxPerWeek)) s.maxPerWeek = Math.max(0, Math.min(7, Math.round(+q.maxPerWeek)));
    if (q.minDaysBetween !== undefined && isFinite(+q.minDaysBetween)) s.minDaysBetween = Math.max(0, Math.min(14, Math.round(+q.minDaysBetween)));
    return s;
}
// 存档里的货架原样(没存过的老账号 = 内置种子;新账号 = 空)。注意别拿 loadPD() 的结果写回:它滤掉了用完的,买回来时就找不到定义了
// 【和 v1 loadPD 同一条规则】种子货架(老账号)缺的内置产品从 DEFAULT_PD 补回来(不按「用完了」过滤,留着定义给「买回来」):
//   v1 每次改货架写的是滤掉了用完的那份,v1 时代用完过的内置产品不在 sk_proddefs1 里;不补的话买回来后在 v2 改不了、拿不掉。
//   第一次写入时就把补回来的持久化了。
function rawDefs(store) {
    const saved = store.lg(K.prodDefs);
    const seeded = shelfSeeded(store);
    if (saved) {
        if (!seeded) return saved;
        const miss = DEFAULT_PD.filter(d => d.builtin && !saved.some(x => x && x.id === d.id));
        return miss.length ? saved.concat(normalizeStatuses(JSON.parse(JSON.stringify(miss)))) : saved;
    }
    return seeded ? normalizeStatuses(JSON.parse(JSON.stringify(DEFAULT_PD))) : [];
}
const PLAN_KEYS = ['role', 'traits', 'schedule'];
function after(store, why, shop, today) {
    if (_batch) { _batch.push([why, shop]); return; }
    syncRegimen(store, why, true, today); shopLocalChange(shop);
}
// 一次放好几件进货架:方案只重出一版(原因合在一起写),不是每件出一版
let _batch = null;
function inBatch(store, today, fn) {
    _batch = [];
    let L; try { fn(); } finally { L = _batch; _batch = null; }
    if (!L.length) return;
    syncRegimen(store, L.slice(0, 3).map(x => x[0]).join('；') + (L.length > 3 ? '，等 ' + L.length + ' 件' : ''), true, today);
    L.forEach(x => shopLocalChange(x[1]));
}
export function localAddProduct(store, o, today) {
    const name = String((o && o.name) || '').trim().slice(0, 80), role = (o && o.role) || '';
    if (!name || !role) return null;
    const list = rawDefs(store);
    const schedule = applySchedulePatch(defaultScheduleFor(role), o.schedule);
    const np = { id: 'custom_' + store.now(), name, cat: ROLE_LABEL[role] || '', notes: (o.notes || []).map(String).filter(Boolean).slice(0, 8),
        journalTag: ['acid', 'mask', 'retinol'].indexOf(schedule.type) >= 0 ? name.slice(0, 16) : '',
        statuses: ['active', 'paused'], labels: { active: '正常使用', paused: '备用' }, pillCls: { active: 'active', paused: 'paused' },
        schedule, paoMonths: Math.max(0, Math.min(60, +o.paoMonths || 0)), builtin: false, addedOn: today, role };
    while (list.some(p => p.id === np.id)) np.id += 'x';
    const tr = cleanTraits(o.traits); if (tr.length) np.traits = tr;
    store.ls(K.prodDefs, list.concat([np]));
    const PS = store.lg(K.prods) || {}; PS[np.id] = 'active'; store.ls(K.prods, PS);
    if (o.opened !== '') { const po = store.lg(K.popen) || {}; po[np.id] = o.opened || today; store.ls(K.popen, po); }
    after(store, '多了：' + name, '添加了「' + name + '」', today);
    return np;
}
// patch:{name, role, traits(null = 删掉自己标的,回到默认), notes[], paoMonths, opened('' = 清掉开封日), schedule{type, time[], maxPerWeek, minDaysBetween}}
//   schedule 只在用户手动动过排法时才带:改了类别又没动排法 = 照新类别重置;动过 = 以他改的为准(其余开关按新类型默认);只改名字 / 开封日这些不碰排法
export function localEditProduct(store, id, patch, today) {
    const list = rawDefs(store), p = list.find(x => x.id === id);
    if (!p) return null;
    // 存档里没写 role 的内置产品(DEFAULT_PD 那 6 支、没存过 sk_proddefs1 的种子账号):编辑 sheet 拿到的是推出来的角色,
    //   和推出来的一样就不算「改了类别」—— 只把角色落盘,排法(洗澡夜偏好这些)、分类名都不动,也不出新的一版方案
    const eff = p.role || ROLE_MAP[p.id] || inferRole(p);
    const planOf = () => JSON.stringify(PLAN_KEYS.map(k => k === 'role' ? (p.role || eff || null) : (p[k] === undefined ? null : p[k])));
    const before = planOf();
    if (patch.name !== undefined && String(patch.name).trim()) p.name = String(patch.name).trim().slice(0, 80);
    if (patch.role && !p.role && patch.role === eff) p.role = eff;
    else if (patch.role && patch.role !== eff) {
        p.role = patch.role; p.cat = ROLE_LABEL[patch.role] || p.cat;
        p.schedule = Object.assign(defaultScheduleFor(patch.role), { time: (p.schedule && p.schedule.time) || defaultScheduleFor(patch.role).time });
    }
    if (patch.schedule) p.schedule = applySchedulePatch(p.schedule || defaultScheduleFor(p.role || eff), patch.schedule);
    if (patch.traits !== undefined) {
        const tr = cleanTraits(patch.traits || []), dflt = TRAIT_MAP[p.id] || [];
        if (patch.traits === null || (!tr.length && !Array.isArray(p.traits))) delete p.traits;
        else if (tr.join() !== dflt.join() || Array.isArray(p.traits)) p.traits = tr;
    }
    if (Array.isArray(patch.notes)) {
        const hidden = (p.notes || []).filter(n => /刮胡/.test(n) && patch.notes.indexOf(n) < 0);   // 不刮胡的人看不到的那几条原样留着
        p.notes = patch.notes.map(String).filter(Boolean).slice(0, 8).concat(hidden);
    }
    if (patch.paoMonths !== undefined) p.paoMonths = Math.max(0, Math.min(60, +patch.paoMonths || 0));
    const t = p.schedule && p.schedule.type;
    if (!p.journalTag && ['acid', 'mask', 'retinol'].indexOf(t) >= 0) p.journalTag = p.name.slice(0, 16);
    store.ls(K.prodDefs, list);
    if (patch.opened !== undefined) {
        const po = store.lg(K.popen) || {};
        if (patch.opened) po[id] = patch.opened; else delete po[id];
        store.ls(K.popen, po);
    }
    if (planOf() !== before) after(store, '改了：' + p.name, '改了「' + p.name + '」', today);
    return p;
}
export function localSetTraits(store, id, traits, today) { return localEditProduct(store, id, { traits }, today); }
// 撤销用:把某件产品的定义整份换回快照
export function localReplaceDef(store, def, today) {
    const list = rawDefs(store), i = list.findIndex(x => x.id === def.id);
    if (i < 0) return false;
    list[i] = JSON.parse(JSON.stringify(def));
    store.ls(K.prodDefs, list);
    after(store, '撤销了对「' + def.name + '」的改动', '撤销了对「' + def.name + '」的改动', today);
    return true;
}
// 撤销「刚加的这一支」:定义、状态、开封日一起拿掉(只给刚入库、还没用过的那支用)
export function localRemoveNewProduct(store, id, today) {
    const list = rawDefs(store), p = list.find(x => x.id === id);
    if (!p) return false;
    store.ls(K.prodDefs, list.filter(x => x.id !== id));
    const PS = store.lg(K.prods) || {}; if (id in PS) { delete PS[id]; store.ls(K.prods, PS); }
    const po = store.lg(K.popen) || {}; if (id in po) { delete po[id]; store.ls(K.popen, po); }
    after(store, '撤销了添加：' + p.name, '撤销了添加「' + p.name + '」', today);
    return true;
}
// 不要了:从流程和货架上拿掉,收进「不要了的」随时能恢复;原因(选填)给顾问看。合并了旧的 备用 / 我不用这个 / 隐藏 / 删除(AUDIT-ux P1-8)
export function localDropProduct(store, id, why, today) {
    const list = rawDefs(store), p = list.find(x => x.id === id);
    if (!p) return null;
    p.hidden = true; p.dropped = { at: today, why: String(why || '').slice(0, 40) };
    store.ls(K.prodDefs, list);
    updateProfile(store, pr => { if ((pr.excluded || []).indexOf(id) >= 0) pr.excluded = pr.excluded.filter(x => x !== id); });
    after(store, '不要了：' + p.name, '「' + p.name + '」不要了' + (why ? '（' + why + '）' : ''), today);
    return p;
}
export function localRestoreProduct(store, id, today) {
    const list = rawDefs(store), p = list.find(x => x.id === id);
    if (!p) return null;
    delete p.hidden; delete p.dropped;
    store.ls(K.prodDefs, list);
    updateProfile(store, pr => { if ((pr.excluded || []).indexOf(id) >= 0) pr.excluded = pr.excluded.filter(x => x !== id); });
    const PS = store.lg(K.prods) || {};
    if (!isSchedActive(p, PS[id] || (p.statuses || [])[0])) { PS[id] = normalStatusOf(p); store.ls(K.prods, PS); }
    after(store, '恢复：' + p.name, '「' + p.name + '」又拿回来用了', today);
    return p;
}

// ══ 日用品(非护肤消耗品):读写都只动 profile.consumables,不碰护肤货架/方案 ══
function consList(pr) { return Array.isArray(pr.consumables) ? pr.consumables : DEFAULT_CONSUMABLES.map(c => Object.assign({}, c)); }
function consSave(store, fn) { return updateProfile(store, pr => { pr.consumables = fn(consList(pr)); }); }
export function localConsToggleLow(store, id) { return consSave(store, list => list.map(c => c.id === id ? Object.assign({}, c, { low: !c.low }) : c)); }
export function localConsGone(store, id) { return consSave(store, list => list.map(c => c.id === id ? Object.assign({}, c, { gone: true, low: false }) : c)); }
export function localConsUnGone(store, id) { return consSave(store, list => list.map(c => c.id === id ? Object.assign({}, c, { gone: false, low: false }) : c)); }
export function localConsAdd(store, name, note) { return consSave(store, list => list.concat([{ id: 'cons_' + store.now(), name: String(name || '').trim().slice(0, 60), note: String(note || '').trim().slice(0, 80), gone: false, low: false }])); }
export function localConsRemove(store, id) { return consSave(store, list => list.filter(c => c.id !== id)); }
export function openConsAddSheet(app) {
    openSheet({ id: 'cons-add-sheet', title: '添加日用品', html:
        `<label class="field"><span>名字</span><input type="text" id="c-name" maxlength="60" placeholder="比如：牙膏、牙线、洗发水" autocomplete="off"></label>
         <label class="field"><span>备注（选填）</span><input type="text" id="c-note" maxlength="80" autocomplete="off"></label>`,
        focus: '#c-name',
        actions: [{ label: '取消' }, { label: '添加', primary: true, keep: true, fn: ov => {
            const name = ov.querySelector('#c-name').value.trim();
            if (!name) { toast('先写个名字'); ov.querySelector('#c-name').focus(); return; }
            localConsAdd(app.store, name, ov.querySelector('#c-note').value);
            closeSheet('cons-add-sheet');
            app.renderAll();
        } }] });
}

// ══ 小工具 ══════════════════════════════════════════════════════════════════════════════
const hm = t => { const d = new Date(t); return isNaN(d) ? '' : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const md = t => { const d = new Date(t); return isNaN(d) ? '' : (d.getMonth() + 1) + '/' + d.getDate(); };
const traitLabel = k => (TRAIT_DEFS.find(t => t.k === k) || {}).l || k;
function curUser(app) { return (app && app.sync && app.sync.state && app.sync.state.user) || null; }
function whoOf(app) { const u = curUser(app); let shown = null; try { shown = app.shownTonight ? app.shownTonight() : null; } catch (e) { } return { name: u && u.displayName ? String(u.displayName).split(' ')[0] : '', shown }; }
function nowMsOf(W) { return new Date(W.today + 'T12:00:00').getTime(); }
export function paoState(W, p) {
    if (!p || p.hidden || !(p.paoMonths > 0)) return null;
    const wo = weeksOpen(W.popen, p.id, nowMsOf(W)); if (wo === null) return null;
    const lim = Math.round(p.paoMonths * 4.345);
    const lead = Math.max(1, Math.min(4, Math.round(lim * 0.15), lim - 1));
    if (wo >= lim) return { over: true, short: '过了保质期', msg: '开封 ' + wo + ' 周，保质期 ' + p.paoMonths + ' 个月，建议换掉' };
    if (wo >= lim - lead) return { over: false, short: '快到保质期', msg: '开封 ' + wo + ' 周，' + lim + ' 周到期' };
    return null;
}
// 货架上的一件 = 还在家、没标不要了、状态启用;其余的(不要了 / 备用)收进「不要了的」(和 v1 一样)
function isDropped(W, p) { return !!p && (p.hidden || isExcluded(W, p) || !isSchedActive(p, statusOf(p, W.ps))); }
function liveShelf(W) {
    return (W.products || []).filter(p => !isDropped(W, p)).sort((a, b) => {
        const ra = ROLE_ORDER.indexOf(a.role), rb = ROLE_ORDER.indexOf(b.role);
        return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
    });
}
// 这件一没、哪一档就断(只看「把脸洗干净 / 洗完有东西护着 / 防晒」这种基本档,和 v1 的 planCriticalProducts 同一口径;判断走 engine/needs)
function criticalGaps(W, p) {
    if (!capsOf(p).some(c => ESSENTIAL_CAPS.indexOf(c) >= 0 || c === 'spf')) return [];
    return gapsIfGone(W, p.id).filter(g => g.key === 'clean' || g.key === 'hydrate' || g.key === 'spf');
}
const ACTIVE_TYPES = ['acid', 'mask', 'retinol'];
function isActive(p) { return ACTIVE_TYPES.indexOf((p.schedule && p.schedule.type) || '') >= 0 || ACTIVE_TYPES.indexOf(p.role) >= 0; }
function rowState(W, p) {
    const pao = paoState(W, p), low = (W.low || []).indexOf(p.id) >= 0;
    if (!p.role) return ['hollow', '还没选它是什么，点开选一下'];
    if (pao && pao.over) return ['caution', '过了保质期'];
    if (low) return ['caution', '快用完'];
    if (pao) return ['hollow', '快到保质期'];
    const intro = introNightsLeft(W, p);
    if (intro) return ['hollow', '新加的 · 试用期还剩 ' + intro + ' 晚'];
    if (restedNow(W, p)) return ['hollow', '这一版先不排'];
    // 和 engine/schedule.js computePlan 的口径一致:猛酸从不自动排;关了自动排班的活性也不排 —— 除非顾问方案点名
    const rr = regimenRules(W), named = rr.source === 'ai' && (includedNow(W, p) || String(rr.acidName || '').split(' / ').map(x => x.trim()).indexOf(p.name) >= 0);
    if (p.role === 'acid' && hasTrait(p, 'strong-exfo') && !named) return ['hollow', '先不排 · 猛酸，皮肤连续稳 4 周后再评估'];
    const sc = p.schedule || {};
    if (isActive(p) && !named && !(sc.enableAutoSchedule && (sc.maxPerWeek ?? 1) > 0)) return ['hollow', '不自动排 · 想用跟顾问说'];
    // 活性的东西被安全闸拦着(就医提醒 / 近 3 天刺激 / 第一晚 / HRT 波动):照实说为什么现在不上
    if (isActive(p) || hasTrait(p, 'scrub')) { const gb = gateBlocks(p, safetyGate(W), W); if (gb) return ['hollow', '现在不上 · ' + gb]; }
    if (criticalGaps(W, p).length) return ['ok', '在用 · 没有能顶替的'];
    return ['ok', p.role === 'spf' ? '在用 · 早上' : '在用'];
}
function rowMeta(W, p) {
    const wo = weeksOpen(W.popen, p.id, nowMsOf(W)), uses = ['acid', 'mask', 'retinol'].indexOf((p.schedule || {}).type) >= 0 ? prodUsageCount(W.journal, p) : 0;
    return [wo === null ? '未开封' : '开封 ' + wo + ' 周', uses ? '用过 ' + uses + ' 次' : ''].filter(Boolean).join(' · ');
}

// ══ 要不要买新的:后台 runner ═══════════════════════════════════════════════════════════
export const SHOP = { delay: 5000 };   // 防抖(毫秒);无头测试 import 本模块把它调小
const URG = [['now', '现在就缺'], ['before_out', '快用完前备上'], ['optional', '可买可不买']];
const R = { app: null, bound: false, timer: null, whyQ: [], again: false, running: null, err: null, hold: false };
// 新用户引导期间(一支一支往空货架上加)不自动判断:那等于「第一次打开」,做完引导她自己点「让顾问判断」(oobe.js 调)
export function holdShop(on) { R.hold = !!on; if (on) { clearTimeout(R.timer); R.timer = null; R.whyQ = []; } }
// 挂监听(幂等)。整合时在 app.js 启动里调一次;没调之前,进顾问 / 产品页也会挂上
export function ensureShopRunner(app) {
    if (app) R.app = app;
    if (!R.bound) { R.bound = true; onShopLocalChange(why => shopLocal(why)); }
}
function shopUid() { const u = curUser(R.app); return u ? u.uid : null; }
export function shopRec(app) {
    let r = null;
    try { r = JSON.parse(app.store.getLocal(LOCAL_KEYS.aiShop)); } catch (e) { }
    const u = curUser(app);
    return (r && u && r.uid === u.uid && r.data && typeof r.data === 'object') ? r : null;
}
export function shopLocal(why) {
    const app = R.app;
    if (R.hold || !app || !app.ai || !app.ai.ready()) return;
    if (!dataNoticeSeen(app)) return;   // 还没看过「顾问会看到什么」:不在后台自动外发(她到产品页点「让顾问判断」照样能用)
    if (why && R.whyQ.indexOf(why) < 0) R.whyQ.push(String(why).slice(0, 80));
    if (R.running) { R.again = true; paintShop(); return; }
    const uid = shopUid();
    clearTimeout(R.timer);
    R.timer = setTimeout(() => {
        R.timer = null;
        const q = R.whyQ; R.whyQ = [];
        if (!app.ai.ready() || shopUid() !== uid) return;
        const rec = shopRec(app);
        if (rec && rec.sig === shopSig(app.world())) { paintShop(); return; }   // 改了又改回来:和上次判断时一样,不花这笔钱
        shopRun(q.slice(0, 4).join('；') || '货架有变化');
    }, SHOP.delay);
    paintShop();
}
export function shopRedo() {
    clearTimeout(R.timer); R.timer = null; R.whyQ = [];
    return shopRun(R.app && shopRec(R.app) ? '她点了「重新判断」' : '她点了「让顾问判断」');
}
// 后端已经 clean_shop 过;这里只保证形状,url 只认 https。
//   picks 是同类排名(只查英国能买到的,线上线下混排,只按好坏排;11/11 Cait 定不查中国):数组顺序就是名次,第一个最好,最多 5 个;basis = 这一环的排序依据一句。
//   11/10 之前存在本机的旧结果没有 basis、最多 3 个型号,照样能画(basis 缺就不显示那一行)。
//   新旧怎么分:后端 clean_shop 给每条带 ranked: true(11/11 起);只看 basis 有没有字不稳(strict schema 只保证字段在,模型偶尔交空串,
//   排好名次的新结果就会被当成旧的)。没有 ranked 的(本机缓存、测试替身)才退回看 basis
export function normShop(d) {
    if (!d || typeof d !== 'object') return null;
    const str = x => String(x == null ? '' : x).trim();
    const items = (Array.isArray(d.items) ? d.items : []).filter(x => x && typeof x === 'object' && (str(x.need) || str(x.what))).map(x => ({
        need: str(x.need), urgency: URG.some(u => u[0] === x.urgency) ? x.urgency : 'optional',
        what: str(x.what), why: str(x.why), cover: str(x.cover), replaces: str(x.replaces), basis: str(x.basis), ranked: x.ranked === true || !!str(x.basis),
        picks: (Array.isArray(x.picks) ? x.picks : []).filter(k => k && str(k.name)).slice(0, 5).map(k => ({
            name: str(k.name), where: str(k.where), price: str(k.price), why: str(k.why), url: /^https:\/\//.test(str(k.url)) ? str(k.url) : '' }))
    }));
    const skip = (Array.isArray(d.skip) ? d.skip : []).filter(x => x && str(x.name)).map(x => ({ name: str(x.name), why: str(x.why) }));
    return { verdict: items.length ? 'buy' : 'none', summary: str(d.summary), items, skip };
}
export async function shopRun(why) {
    const app = R.app;
    if (!app || !app.ai.ready() || R.running) return;
    const uid = shopUid(), W = app.world(), sig = shopSig(W), trigger = why || '货架有变化';
    R.running = { uid, sig }; R.err = null;
    paintShop();
    try {
        const r = await app.ai.api.shop(buildSkincareContext(W, whoOf(app)), trigger);
        const d = normShop(r && r.data);
        if (!d) throw new Error('顾问这次没给出结论');
        if (shopUid() === uid) app.store.setLocal(LOCAL_KEYS.aiShop, JSON.stringify({ uid, sig, at: new Date().toISOString(), trigger, data: d, model: (r && r.model) || '', cost: (r && r.cost) || 0 }));
    } catch (e) {
        if (shopUid() === uid) R.err = { uid, sig, msg: e.message || '顾问出错了' };
    }
    R.running = null;
    paintShop();
    if (R.again) { R.again = false; if (shopUid() === uid) shopLocal(''); else R.whyQ = []; }
}
function shopOfflineHtml(W) {
    const shop = shopItems(W);
    if (!shop.length) return '<p class="note">家里现有的东西够凑一套完整方案，暂时不用买。</p>';
    return `<p class="note">看的是这套方案缺不缺一环。家里剩下的东西都顶不了的那一项，才需要买。</p>
        <ol class="shop-off">${shop.map(g => `<li>
            <span class="lede">${g.soon ? '快了：' : ''}${esc(g.what)}</span>
            <span class="note ink">${esc(g.why)}</span>
            ${g.how ? `<span class="note">挑选标准：${esc(g.how)}</span>` : ''}
            ${g.pick ? `<span class="note">参考：${esc(g.pick.name)}${g.pick.price ? '（' + esc(g.pick.price) + '）' : ''}，${esc(g.pick.why)}</span>` : ''}</li>`).join('')}</ol>`;
}
// 一条要买的:缺哪一环(h3)→ 买哪类 / 为什么 / 买到之前谁顶 → 同类排名(排序依据一句 + 名次 1~5 的列表,第 1 名最好)。
//   名次是顾问按「这一支对她这张脸好不好」排的,不按价格:所以价钱和在哪买退到名字下面一行,不跟名次抢位置。
//   顾问一个都没查实时 picks 是空的,basis 里写了查过哪些渠道,照实给出来,不留一个空的排名标题
// 11/26 起顾问每一环只交 1 支(替她拍板,不给类别让她挑):产品名当标题,价格 · 在哪买紧跟着,「用来干什么」退到下面一行。
//   多个型号的(11/26 之前存在本机的排名结果)照旧画成名次列表。
function shopOneHtml(x) {
    const k = x.picks[0], pw = [k.price, k.where].filter(Boolean).join(' · ');
    const nm = k.url ? `<a class="pick-n shop-buy-n" href="${esc(k.url)}" target="_blank" rel="noopener noreferrer">${esc(k.name)}</a>` : esc(k.name);
    const use = [x.need, x.what].filter(Boolean).join('：');
    return `<div class="shop-it shop-one">
            <h3 class="shop-need shop-buy">${nm}</h3>
            ${pw ? `<p class="pick-m">${esc(pw)}</p>` : ''}
            ${use || x.replaces ? `<p class="note">用来${use ? '：' + esc(use) : ''}${x.replaces ? `，接班「${esc(x.replaces)}」` : ''}</p>` : ''}
            ${k.why ? `<p class="note ink">${esc(k.why)}</p>` : ''}
            ${x.basis ? `<p class="note shop-basis">为什么是它：${esc(x.basis)}</p>` : ''}
            ${x.why ? `<p class="note">为什么要买：${esc(x.why)}</p>` : ''}
            ${x.cover ? `<p class="note">买到之前：${esc(x.cover)}</p>` : ''}
        </div>`;
}
function shopItemHtml(x) {
    const n = x.picks.length;
    if (x.ranked && n === 1) return shopOneHtml(x);
    // 没排名次的是改规则之前存下的旧结果(最多 3 个、没按名次排):只叫「型号」,不冒充排名
    const hd = !x.ranked ? '型号' : n > 1 ? '同类前 ' + n + ' 名，第 1 名最好' : '同类只查实了 1 个';
    const rank = !n ? (x.basis ? `<p class="note shop-basis">型号没查实：${esc(x.basis)}</p>` : '')
        : `<div class="shop-rank"><p class="sec-t">${hd}</p>
            ${x.basis ? `<p class="note ink shop-basis">排序依据：${esc(x.basis)}</p>` : ''}
            <ol class="picks">${x.picks.map((k, i) => {
                const pw = [k.price, k.where].filter(Boolean).join(' · ');
                return `<li class="pick"><span class="pick-no">${i + 1}</span><div class="pick-b">${k.url
                    ? `<a class="pick-n" href="${esc(k.url)}" target="_blank" rel="noopener noreferrer">${esc(k.name)}</a>`
                    : `<span class="pick-n">${esc(k.name)}</span>`}${pw ? `<span class="pick-m">${esc(pw)}</span>` : ''}${k.why ? `<span class="pick-w">${esc(k.why)}</span>` : ''}</div></li>`;
            }).join('')}</ol></div>`;
    return `<div class="shop-it">
            <h3 class="shop-need">${esc(x.need || x.what)}${x.replaces ? `<span class="note">，接班「${esc(x.replaces)}」</span>` : ''}</h3>
            ${x.what && x.need ? `<p class="note">${esc(x.what)}</p>` : ''}
            ${x.why ? `<p class="note ink">为什么：${esc(x.why)}</p>` : ''}
            ${x.cover ? `<p class="note">买到之前：${esc(x.cover)}</p>` : ''}
            ${rank}
        </div>`;
}
export function shopHtml(app, W) {
    const acc = app.ai.access(), ready = app.ai.ready();
    const head = (btn, meta) => `<div class="sec-h"><h2 class="pr-h">要不要买新的</h2>${btn}</div>${meta ? `<p class="meta" id="pr-shop-meta">${meta}</p>` : ''}`;
    const copy = `<button type="button" class="btn-link sm quiet" id="pr-shop-copy">复制清单</button>`;
    if (acc !== 'on') {
        const why = acc === 'out' ? '登录并开通顾问后，顾问会联网查英国能买到的，直接告诉你每样买哪一支。下面是离线判断。' : acc === 'none' ? '顾问还没开通（邀请制），下面是离线判断。' : '这个账号用不了顾问，下面是离线判断。';
        return head(copy, '') + `<p class="note faint" id="pr-shop-st">${esc(why)}</p><div id="pr-shop-off">${shopOfflineHtml(W)}</div>`;
    }
    const uid = (curUser(app) || {}).uid, rec = shopRec(app);
    const busy = !!(R.running && R.running.uid === uid), queued = !!R.timer;
    const err = R.err && R.err.uid === uid ? R.err : null;
    const fresh = !!rec && rec.sig === shopSig(W);
    const redo = ready ? `<button type="button" class="btn-link sm" id="pr-shop-redo"${busy ? ' disabled' : ''}>${busy ? '在查…' : rec ? '重新判断' : '让顾问判断'}</button>` : '';
    if (!rec || (!fresh && err && !busy)) {
        const line = busy ? '顾问在查英国能买到的、替你挑定每样买哪一支，要一分钟以上。下面先按离线规则看。'
            : err ? '顾问这次没查成（' + err.msg + '），下面先按离线规则看。'
                : queued ? '货架变了，过几秒让顾问判断。下面先按离线规则看。'
                    : ready ? '还没让顾问判断过。下面先按离线规则看。' : '顾问连上之后能联网查、直接告诉你买哪一支。下面先按离线规则看。';
        return head(`<span class="btn-row">${redo}${copy}</span>`, '') + `<p class="note" id="pr-shop-st" role="status">${esc(line)}</p><div id="pr-shop-off">${shopOfflineHtml(W)}</div>`;
    }
    const d = rec.data;
    const st = busy ? '顾问在查…（上次的结果先留着）' : !fresh ? '货架变了，结果可能过时' + (queued ? '，过几秒重判' : '') : '';
    // meta 照实说这份结果是哪种:改规则之前存在本机的旧结果没排名次,不能写「同类按好坏排名」。
    //   旧结果不自动重判(货架没变就不花这笔钱),只把话说清楚,要排名她点「重新判断」。用逗号分句,不用「A · B · C」串联
    const ranked = d.items.some(x => x.ranked), oldShape = d.verdict === 'buy' && !ranked;
    const many = d.items.some(x => x.ranked && x.picks.length > 1);   // 11/26 之前存的排名结果(每样 3~5 个)
    const meta = esc(md(rec.at) + ' ' + hm(rec.at) + ' 顾问判断的，' + (oldShape ? '这是改规则之前的结果，型号没排名次' : many ? '这是改规则之前的结果，每样列了几个' : '每样直接给了要买的那一支') + '，货架变了会自动重判。');
    let h = head(`<span class="btn-row">${redo}${copy}</span>`, meta);
    if (st) h += `<p class="note shop-st" id="pr-shop-st" role="status">${esc(st)}</p>`;
    else if ((oldShape || many) && ready) h += `<p class="note shop-st" id="pr-shop-st" role="status">规则改了：现在每样直接告诉你买哪一支。点「重新判断」看。</p>`;
    h += `<p class="lede pr-shop-sum">${d.verdict === 'none' ? '现在不用买。' : ''}${esc(d.summary || '')}</p>`;
    if (rec.trigger) h += `<p class="note faint">这次判断是因为：${esc(rec.trigger)}</p>`;
    h += '<div id="pr-shop-list">';
    URG.forEach(([u, label]) => {
        const list = d.items.filter(x => x.urgency === u);
        if (!list.length) return;
        h += `<div class="shop-g" data-urg="${u}"><div class="shop-gh"><span class="dot ${u === 'now' ? 'caution' : 'hollow'}"></span><span class="sec-t">${label}</span></div>${list.map(shopItemHtml).join('')}</div>`;
    });
    h += '</div>';
    if (d.skip.length) h += `<div class="shop-skip" id="pr-shop-skip"><span class="sec-t">这些不用买</span><ul class="list note">${d.skip.map(x => `<li>${esc(x.name)}${x.why ? '：' + esc(x.why) : ''}</li>`).join('')}</ul></div>`;
    return h;
}
function shopCopyText(app, W) {
    const rec = app.ai.access() === 'on' ? shopRec(app) : null;
    if (rec) {
        const d = rec.data;
        if (d.verdict === 'none') return '现在不用买。' + (d.summary || '');
        const lines = ['护肤要买的（顾问 ' + md(rec.at) + ' ' + hm(rec.at) + ' 判断）', d.summary || ''];
        URG.forEach(([u, label]) => {
            const list = d.items.filter(x => x.urgency === u); if (!list.length) return;
            lines.push('', label);
            // 发给对方一起挑:每个型号带名次(第 1 名最好)和为什么排这里,一环的排序依据写在型号前面
            list.forEach((x, i) => {
                if (x.ranked && x.picks.length === 1) {   // 11/26 起:每一环只有替她拍板的那一支,产品名打头
                    const k = x.picks[0], pw = [k.price, k.where].filter(Boolean);
                    lines.push((i + 1) + '. ' + k.name + (pw.length ? '（' + pw.join('，') + '）' : '') + (k.url ? ' ' + k.url : ''));
                    const use = [x.need, x.what].filter(Boolean).join('：');
                    if (use || x.replaces) lines.push('   用来' + (use ? '：' + use : '') + (x.replaces ? '，接班「' + x.replaces + '」' : ''));
                    if (x.basis) lines.push('   为什么是它：' + x.basis);
                    return;
                }
                lines.push((i + 1) + '. ' + (x.need || x.what) + (x.replaces ? '（接班「' + x.replaces + '」）' : ''));
                if (x.what && x.need) lines.push('   买哪类：' + x.what);
                if (x.why) lines.push('   为什么：' + x.why);
                if (x.basis) lines.push((x.picks.length ? '   排序依据：' : '   型号没查实：') + x.basis);
                x.picks.forEach((k, j) => {
                    const pw = [k.price, k.where].filter(Boolean), rk = x.ranked ? '第 ' + (j + 1) + ' 名 ' : '';   // 旧结果没排名次,不写「第几名」
                    lines.push('   ' + rk + '型号：' + k.name + (pw.length ? '（' + pw.join('，') + '）' : '') + (k.url ? ' ' + k.url : ''));
                    if (k.why) lines.push('      理由：' + k.why);
                });
            });
        });
        if (d.skip.length) lines.push('', '这些不用买：' + d.skip.map(x => x.name).join('、'));
        return lines.join('\n');
    }
    const shop = shopItems(W);
    if (!shop.length) return '家里现有的东西够凑一套完整方案，暂时不用买。';
    return '护肤要买的（按方案缺口）\n\n' + shop.map((g, i) => (i + 1) + '. ' + g.what + '\n   为什么：' + g.why + (g.how ? '\n   挑选标准：' + g.how : '') + (g.pick ? '\n   参考：' + g.pick.name : '')).join('\n\n');
}
function bindShop(box, app) {
    const r = box.querySelector('#pr-shop-redo'); if (r) r.addEventListener('click', () => { shopRedo(); });
    const c = box.querySelector('#pr-shop-copy');
    if (c) c.addEventListener('click', () => {
        const txt = shopCopyText(app, app.world());
        try { navigator.clipboard.writeText(txt).then(() => toast('清单复制好了'), () => sysAlert(txt, '清单')); } catch (e) { sysAlert(txt, '清单'); }
    });
}
// 首页「要不要买」那一行的现状:只读本机现成的结果(shopRec / engine/needs),不发请求
export function shopNowText(app, W) {
    if (app.ai.access() !== 'on') {
        const g = shopItems(W), now = g.filter(x => !x.soon).length;
        return !g.length ? '没有要买的' : now ? '现在就缺 ' + now + ' 样' : g.length + ' 样快用完了';
    }
    const rec = shopRec(app);
    if (!rec) return '还没判断';
    const d = rec.data, now = d.items.filter(x => x.urgency === 'now').length;
    const base = !d.items.length ? '没有要买的' : now ? '现在就缺 ' + now + ' 样' : d.items.length + ' 样可以备着';
    return base + (rec.sig === shopSig(W) ? '' : ' · 可能过时');
}
function shopNavHtml(app, W) { return navRow('#/products/shop', '要不要买', shopNowText(app, W), 'pr-go-shop'); }
function paintShop() {
    const app = R.app; if (!app) return;
    const box = document.getElementById('pr-shop');
    if (box) { box.innerHTML = shopHtml(app, app.world()); bindShop(box, app); }
    const nav = document.getElementById('pr-go-shop');   // 在首页时,顾问判断完了把现状那一句也换掉
    if (nav) nav.outerHTML = shopNavHtml(app, app.world());
}

// ══ 拍产品(/api/vision,一次最多 MAX_SHOTS 张)→ 认出几件给几件 → 每件她确认才入库 → 能撤销 ═════════════════
// 一件可以拍几面(正面、背面成分表),也可以一次拍好几件;同一件的几张由顾问合成一件(后端再按名字合一次)。
// scan  = 拍好还没认的照片(只在内存,不存盘):{shots[{id, url}], msg, reading, opts}。关掉弹层、断网失败都不丢;换账号清
// label = 认出来的:{owner, at, items[], busy(正在认的那几张 | null), err, note, unused[照片], opts}
//   items[] = {state:'confirm'|'done'|'undone'|'skipped', data{name, note}, role, traits[], shots[这一件用到的照片], matchId, newId, snap(改之前的定义)}
let scan = null, label = null;
// 换账号:上一个人拍的照片、刚认出来的(含撤销用的产品快照)、「要不要买」排着的那次都清掉(app.js clearLocalExtras 调;R.running 自带 uid 守卫)
export function resetForUser() { scan = null; label = null; closeSheet('scan-sheet'); closeSheet('scan-res'); clearTimeout(R.timer); R.timer = null; R.whyQ = []; R.again = false; R.err = null; }
const ownerOf = app => (app.store && app.store.state && app.store.state.owner) || '';
// 认出来的只给拍的那个账号:换了账号就当没有(不渲染、不入库、不撤销)
const labelMine = app => !!label && label.owner === ownerOf(app);
const scanOf = app => (scan && scan.owner === ownerOf(app)) ? scan : (scan = { owner: ownerOf(app), shots: [], msg: '', reading: false, opts: {} });
const norm = s => String(s || '').toLowerCase().replace(/[\s'’·\-_.,()（）%]/g, '');
const sameName = (p, n) => norm(p.name) === norm(n);
export function matchProduct(W, name) {
    const n = norm(name); if (n.length < 3) return null;
    const live = (W.products || []).filter(p => !p.hidden);
    return live.find(p => norm(p.name) === n) || live.find(p => norm(p.name).length >= 4 && (n.indexOf(norm(p.name)) >= 0 || norm(p.name).indexOf(n) >= 0)) || null;
}
// opts = {sheet:true(引导里用:产品页被全屏引导挡着,结果摆在弹层里), onSaved(id, wasNew)}
export function openScan(app, opts) {
    const S = scanOf(app); S.opts = opts || {}; S.msg = '';
    const ov = openSheet({ id: 'scan-sheet', title: '拍产品', onClose: () => paintLabel(app), html: `
        <p class="note">一件可以拍几面，比如正面一张、背面成分表一张；几件一起拍也行，顾问会分开认，同一件的几张合成一件。一次最多 ${MAX_SHOTS} 张。</p>
        <div class="acts"><label class="btn file-btn">${ico('camera')}<span id="scan-cam-t"></span><input type="file" accept="image/*" capture="environment" id="scan-cam"></label>
            <label class="btn file-btn">从相册选<input type="file" accept="image/*" multiple id="scan-lib" aria-label="从相册选，可以多选"></label></div>
        <div id="scan-dyn"></div>` });
    const pick = async files => {
        S.msg = ''; S.reading = true; paintScan(app);
        const r = await readShots(files, MAX_SHOTS - S.shots.length);
        const room = Math.max(0, MAX_SHOTS - S.shots.length);
        r.over += Math.max(0, r.urls.length - room);
        r.urls.slice(0, room).forEach(u => S.shots.push(newShot(u)));
        S.reading = false; S.msg = addedText(r); paintScan(app);
    };
    onFiles(ov.querySelector('#scan-cam'), pick); onFiles(ov.querySelector('#scan-lib'), pick);
    ov.addEventListener('click', e => {
        const x = e.target && e.target.closest && e.target.closest('[data-shot-x]');
        if (x) { const i = S.shots.findIndex(y => y.id === +x.dataset.shotX); if (i >= 0) S.shots.splice(i, 1); S.msg = ''; paintScan(app); return; }
        if (e.target && e.target.closest && e.target.closest('#scan-go')) runScan(app);
    });
    paintScan(app);
    return ov;
}
// 只重画会变的那块:两个选照片的按钮不动(系统相机开着时重画会丢掉选回来的照片)
function paintScan(app) {
    const S = scanOf(app), box = document.getElementById('scan-dyn'); if (!box) return;
    const n = S.shots.length, full = n >= MAX_SHOTS;
    document.getElementById('scan-cam-t').textContent = n ? '再拍一张' : '拍一张';
    ['scan-cam', 'scan-lib'].forEach(id => { const el = document.getElementById(id); el.disabled = full; });
    const left = n > MAX_SHOTS ? '删掉 ' + (n - MAX_SHOTS) + ' 张再认' : full ? '满了，先认这一批' : '还能加 ' + (MAX_SHOTS - n) + ' 张';
    box.innerHTML = (n ? shotsHtml(S.shots) : '')
        + (S.reading || S.msg ? `<p class="note ink" id="scan-msg" role="status">${esc(S.reading ? '在读照片…' : S.msg)}</p>` : '')
        + (n ? `<p class="meta" id="scan-count">${n} 张 · ${left}</p><div class="acts"><button type="button" class="btn btn-primary" id="scan-go"${S.reading || n > MAX_SHOTS ? ' disabled' : ''}>认这 ${n} 张</button></div>` : '');
}
export async function runScan(app) {
    const S = scanOf(app), owner = ownerOf(app);
    if (!S.shots.length || S.shots.length > MAX_SHOTS || S.reading) return;
    if (labelMine(app) && label.busy) { toast('上一批还没认完，等它认完再点'); return; }
    const sent = S.shots; S.shots = [];
    // 上一批里还没确认的留着,处理完的收起来
    const L = label = { owner, at: Date.now(), items: labelMine(app) ? label.items.filter(x => x.state === 'confirm') : [], busy: sent, err: '', note: '', unused: [], opts: S.opts };
    closeSheet('scan-sheet');
    if (S.opts.sheet) openSheet({ id: 'scan-res', title: '认出来的', html: '<div id="scan-res-box"></div>' });
    paintLabel(app);
    const mine = () => ownerOf(app) === owner && label === L;   // 等结果的时候换了账号:这是上一个人的,丢掉
    try {
        if (!app.ai.ready()) {
            await app.ai.probe(true);
            if (!app.ai.ready()) throw new Error(app.ai.state.down ? '顾问暂时连不上。' : '顾问还没开通。');
        }
        const r = await app.ai.api.vision(buildSkincareContext(app.world(), whoOf(app)), sent.map(x => x.url));
        if (!mine()) return;
        L.busy = null;
        if (!acceptLabels(app, (r && r.data) || {}, sent)) { L.err = '没认出护肤品' + (L.note ? '：' + L.note : '。'); L.note = ''; }
    } catch (e) {
        if (!mine()) return;
        L.busy = null; L.err = '没认成：' + (e.message || '顾问出错了');
    }
    if (L.err) S.shots = sent.concat(S.shots);   // 没成:照片原样放回去
    paintLabel(app);
}
// 认出来的先摆出来让她看:家里有这支 → 补特性;没有 → 新加一支。都要她点了才写。返回这次多了几件
export function acceptLabels(app, d, shots) {
    const L = label, W = app.world(), old = L.items.length, note = String(d.note || '').trim();
    (Array.isArray(d.products) ? d.products : []).forEach(x => {
        const name = String(x.name || '').trim(), traits = cleanTraits(x.traits), nt = String(x.note || '').trim();
        let role = ROLE_FROM_CN[String(x.role || '').trim()] || '';
        if (role === 'acid' && (traits.indexOf('clay') >= 0 || traits.indexOf('scrub') >= 0)) role = 'mask';
        const pics = (Array.isArray(x.photos) ? x.photos : []).map(i => shots[i - 1]).filter(Boolean);
        const dup = name && L.items.find(y => y.state === 'confirm' && sameName(y.data, name));   // 和上一批还没确认的是同一件:并进去
        if (dup) { traits.forEach(t => { if (dup.traits.indexOf(t) < 0) dup.traits.push(t); }); dup.role = dup.role || role; dup.shots = dup.shots.concat(pics); if (nt) dup.data.note = (dup.data.note + ' ' + nt).trim(); return; }
        L.items.push({ state: 'confirm', data: { name, note: nt }, role, traits, shots: pics, matchId: '' });
    });
    // 对上货架:两件都像同一支时,名字一模一样的那件算它,另一件当新的(顾问已经分成两件了,不能都写进同一支)
    const open = L.items.filter(x => x.state === 'confirm'), hits = open.map(x => matchProduct(W, x.data.name));
    open.forEach((x, i) => {
        const h = hits[i];
        const lose = h && open.some((y, j) => j !== i && hits[j] === h && (sameName(h, y.data.name) || (!sameName(h, x.data.name) && j < i)));
        x.matchId = h && !lose ? h.id : '';
        if (x.matchId) x.role = h.role || x.role;
    });
    L.note = note;
    L.unused = (Array.isArray(d.unused) ? d.unused : []).map(i => shots[i - 1]).filter(Boolean);
    return L.items.length - old || (Array.isArray(d.products) ? d.products.length : 0);
}
const canSave = x => x.state === 'confirm' && !!(x.matchId || (x.data.name && x.role));
function labelItemHtml(W, x, i) {
    const hit = x.matchId ? (W.products || []).find(p => p.id === x.matchId) : null;
    const name = (hit && hit.name) || x.data.name || '没认出名字';
    const b = (act, cls, txt) => `<button type="button" class="${cls}" data-lbl="${act}" data-i="${i}">${txt}</button>`;
    if (x.state !== 'confirm') return `<div class="pr-lbl done" data-i="${i}"><span class="note">${esc(name)}${x.state === 'undone' ? ' 已撤销。' : x.state === 'skipped' ? ' 没加。' : x.newId ? ' 加进货架了。' : x.snap ? ' 的特性已补进货架。' : ' 本来就在货架上。'}</span>
        ${x.state === 'done' && (x.newId || x.snap) ? b('undo', 'btn-link sm', '撤销') : x.state === 'skipped' ? b('back', 'btn-link sm quiet', '还是要加') : ''}</div>`;
    const kv = [['认成', name + (x.role ? ' · ' + (ROLE_LABEL[x.role] || x.role) : ' · 没认出是什么')],
        ['特性', x.traits.length ? x.traits.map(traitLabel).join(' · ') : '没读出特性'],
        ['货架上', !hit ? '新的一支，会加进货架，开封日记今天' : x.traits.length ? '家里已经有这支，会把特性补进去' : '家里已经有这支，没有要补的']];
    if (x.data.note) kv.push(['顾问说', x.data.note]);
    return `<div class="pr-lbl" data-i="${i}"><p class="pr-label-name">${esc(name)}</p>
        ${x.shots.length ? shotsHtml(x.shots, { del: false }) : ''}
        <dl class="pr-kv">${kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        <div class="acts">${canSave(x) ? b('ok', 'btn btn-primary', '对，入库') + b('edit', 'btn', '读错了，改一下') : b('edit', 'btn btn-primary', x.data.name ? '选一下是什么，再入库' : '补上名字，再入库')}</div>
        ${b('skip', 'btn-link sm quiet', '这件不加')}</div>`;
}
function labelHtml(app, W) {
    const L = labelMine(app) ? label : null, S = scan && scan.owner === ownerOf(app) ? scan : null, left = S ? S.shots.length : 0;
    const b = (act, cls, txt) => `<button type="button" class="${cls}" data-lbl="${act}">${txt}</button>`;
    const pending = L && L.items.some(x => x.state === 'confirm'), ready = L ? L.items.filter(canSave).length : 0;
    let h = '';
    if (L && L.items.length) {
        h += `<div class="sec-h"><span class="sec-t rev">${pending ? '认出 ' + L.items.length + ' 件' : '刚认的'}</span><span class="meta">${esc(hm(L.at))}</span></div>`
            + L.items.map((x, i) => labelItemHtml(W, x, i)).join('');
        if (ready > 1) h += `<div class="acts">${b('all', 'btn btn-primary', '都入库（' + ready + ' 件）')}</div>`;
        if (L.note || L.unused.length) h += `<p class="note pr-lbl-note">${esc(L.note || '有 ' + L.unused.length + ' 张没认出是什么产品。')}</p>${L.unused.length ? shotsHtml(L.unused, { del: false }) : ''}`;
        if (!pending && !L.busy) h += b('close', 'btn-link sm quiet', '收起');
    }
    if (L && L.busy) h += `<p class="note" role="status">在认这 ${L.busy.length} 张照片，一般十几秒。可以先做别的，认好了摆在这里。</p>`;
    else if (left && L && L.err) h += `<p class="note ink">${esc(L.err)}</p><p class="note">${left} 张照片都还在。</p><div class="btn-row">${b('retry', 'btn', '再试一次')}${b('open', 'btn-link sm', '看照片')}${b('manual', 'btn-link sm', '手动加')}${b('drop', 'btn-link sm quiet', '不要了')}</div>`;
    else if (left && !hasSheet('scan-sheet')) h += `<p class="note ink">拍了 ${left} 张，还没认。</p><div class="btn-row">${b('open', 'btn', '接着拍')}${b('drop', 'btn-link sm quiet', '不要了')}</div>`;
    return h ? `<div class="pr-label">${h}</div>` : '';
}
function rawDef(store, id) { const p = rawDefs(store).find(x => x.id === id); return p ? JSON.parse(JSON.stringify(p)) : null; }
// 入库一件(她点了才走到这):返回产品 id;没写成 → ''
function saveItem(app, x) {
    const store = app.store, t = app.today();
    if (x.matchId && !rawDef(store, x.matchId)) x.matchId = '';   // 认完之后那支从货架上撤销了:当新的一支加
    if (x.matchId) {
        if (x.traits.length) { x.snap = rawDef(store, x.matchId); localSetTraits(store, x.matchId, x.traits, t); }   // 没读出特性(只拍了正面)就不动:别把她自己标过的清掉
    } else {
        const np = localAddProduct(store, { name: x.data.name, role: x.role, traits: x.traits, notes: x.data.note ? ['顾问读成分表：' + x.data.note.slice(0, 80)] : [] }, t);
        if (!np) return '';
        x.newId = np.id;
    }
    x.state = 'done';
    return x.newId || x.matchId;
}
function labelAct(app, act, i) {
    const store = app.store, t = app.today(), L = label, S = scanOf(app);
    const redraw = () => { app.renderAll(); paintLabel(app); };
    if (act === 'retry' && S.shots.length > MAX_SHOTS) act = 'open';   // 认的时候又拍了新的,加起来超了:先打开让她删几张
    if (act === 'open') { closeSheet('scan-res'); openScan(app, (L && L.opts) || S.opts); if (L) L.err = ''; paintLabel(app); return; }
    if (act === 'drop') { S.shots = []; if (L) { L.err = ''; if (!L.items.length) label = null; } if (!label) closeSheet('scan-res'); paintLabel(app); return; }
    if (!L) return;
    if (!labelMine(app)) { label = null; paintLabel(app); return; }
    if (act === 'retry') { S.opts = L.opts; runScan(app); return; }
    if (act === 'close') { label = null; closeSheet('scan-res'); paintLabel(app); return; }
    if (act === 'manual') { closeSheet('scan-res'); openAddSheet(app, L.opts.sheet ? { stay: true, onSaved: L.opts.onSaved } : {}); return; }
    const told = (pid, wasNew) => { if (pid && L.opts.onSaved) L.opts.onSaved(pid, wasNew); };
    if (act === 'all') {
        const did = [];
        inBatch(store, t, () => L.items.filter(canSave).forEach(x => { const pid = saveItem(app, x); if (pid) did.push([pid, !!x.newId]); }));
        redraw(); did.forEach(x => told(x[0], x[1]));
        return;
    }
    const x = L.items[i]; if (!x) return;
    if (act === 'ok' && canSave(x)) {
        const pid = saveItem(app, x);
        if (!pid) { toast('先写个名字、选一下它是什么'); return; }
        redraw(); told(pid, !!x.newId);
    } else if (act === 'edit' && x.state === 'confirm') {
        const before = x.matchId ? rawDef(store, x.matchId) : null;
        const hit = before && !x.traits.length ? null : x.traits;   // 家里有、又没读出特性:编辑框里照它现在的特性,不预填成空的
        openEditSheet(app, x.matchId || null, { name: x.data.name, role: x.role, traits: hit, note: x.data.note ? '顾问读成分表：' + x.data.note : '顾问按照片预填的，看一眼再存。' }, {
            onSaved: (pid, wasNew) => { x.state = 'done'; if (wasNew) { x.newId = pid; x.data.name = (rawDef(store, pid) || x.data).name; } else { x.matchId = pid; x.snap = before; } paintLabel(app); told(pid, wasNew); }
        });
    } else if (act === 'skip' && x.state === 'confirm') { x.state = 'skipped'; paintLabel(app); }
    else if (act === 'back' && x.state === 'skipped') { x.state = 'confirm'; paintLabel(app); }
    else if (act === 'undo' && x.state === 'done') {
        if (x.newId) localRemoveNewProduct(store, x.newId, t);
        else if (x.snap) localReplaceDef(store, x.snap, t);
        x.state = 'undone';
        redraw();
        toast('已撤销');
    }
}
const bindLabel = (box, app) => box.querySelectorAll('[data-lbl]').forEach(b => b.addEventListener('click', () => labelAct(app, b.dataset.lbl, +b.dataset.i)));
// 同一份结果画在两个地方:产品页顶上;引导里是弹层(#scan-res-box)
function paintLabel(app) {
    ['pr-label-box', 'scan-res-box'].forEach(id => { const box = document.getElementById(id); if (box) { box.innerHTML = labelHtml(app, app.world()); bindLabel(box, app); } });
}

// ══ 添加 / 编辑 ═════════════════════════════════════════════════════════════════════════
// 添加:拍产品优先(顾问开通了才有),否则先选「这是什么」(推断不出来就问,绝不默认成保湿)
// opts = {onSaved(id, wasNew), stay(不跳到产品页,引导里用)}
export function openAddSheet(app, opts) {
    opts = opts || {};
    const canPhoto = app.ai.access() === 'on';
    openSheet({ id: 'add-sheet', title: '添加产品', html:
        (canPhoto ? `<button type="button" class="btn btn-primary btn-block" id="add-photo">${ico('camera')}拍产品，自动认是什么</button>` : '') +
        `<div class="sec-t add-q">${canPhoto ? '或者手动加。' : ''}这是什么？</div>
        <div class="add-roles">${ADD_ROLES.map(([r, l]) => `<button type="button" class="btn" data-role="${r}">${esc(l)}</button>`).join('')}</div>`,
        onMount: ov => {
            const f = ov.querySelector('#add-photo');
            if (f) f.addEventListener('click', () => { closeSheet('add-sheet'); if (!opts.stay && app.show) app.show('products'); openScan(app, opts.stay ? { sheet: true, onSaved: opts.onSaved } : {}); });
            ov.querySelectorAll('[data-role]').forEach(b => b.addEventListener('click', () => { closeSheet('add-sheet'); openEditSheet(app, null, { role: b.dataset.role }, opts); }));
        } });
}
// pid = null → 新加;prefill = {name, role, traits[], note};opts.onSaved(id, wasNew)
export function openEditSheet(app, pid, prefill, opts) {
    prefill = prefill || {}; opts = opts || {};
    const W = app.world();
    const prod = pid ? (W.products || []).find(p => p.id === pid) || rawDef(app.store, pid) : null;
    const role0 = prefill.role || (prod && prod.role) || '';
    const tr0 = prefill.traits ? cleanTraits(prefill.traits) : (prod ? traitsOf(prod) : []);
    const name0 = prefill.name || (prod ? prod.name : '');
    const open0 = pid ? ((W.popen || {})[pid] || '') : W.today;
    const notes0 = prod ? visNotes(prod, W.profile).join('\n') : '';
    const sch0 = (prod && prod.schedule) || defaultScheduleFor(role0 || 'moist');   // 怎么排:就是现在存着的;新加的 = 按类别的默认
    const time0 = (sch0.time && sch0.time.length ? sch0.time : ['pm']);
    const html = `${prefill.note ? `<p class="note pr-pre">${esc(prefill.note)}</p>` : ''}
        <label class="field"><span>名字</span><input type="text" id="m-name" maxlength="80" value="${esc(name0)}" placeholder="比如：理肤泉 B5 修复霜" autocomplete="off"></label>
        <div class="field"><span>这是什么</span><div class="chips" id="m-role" role="radiogroup" aria-label="这是什么">${ADD_ROLES.map(([r, l]) => `<button type="button" class="chip" role="radio" data-v="${r}" aria-checked="${role0 === r}">${esc(l)}</button>`).join('')}</div></div>
        <label class="field"><span>开封日期（没开封就清空）</span><input type="date" id="m-open" value="${esc(open0)}" max="${esc(W.today)}"></label>
        <details class="fold pr-adv"><summary><span class="fold-sum"><span class="lede">成分特性、保质期、备注</span></span></summary><div class="fold-body">
            <div class="sec-t">成分特性（判断温不温和、闷不闷、能不能镇静）</div>
            <div class="chips" id="m-traits">${TRAIT_DEFS.map(t => `<button type="button" class="chip" data-v="${t.k}" aria-pressed="${tr0.indexOf(t.k) >= 0}">${esc(t.l)}</button>`).join('')}</div>
            <label class="field field-row"><span>保质期（开封后几个月，0 = 不提醒）</span><input type="text" inputmode="numeric" id="m-pao" value="${esc(prod ? prod.paoMonths || 0 : 0)}"></label>
            <label class="field"><span>备注（每行一条）</span><textarea id="m-notes" rows="2">${esc(notes0)}</textarea></label>
            <div class="pr-sched" id="m-sched"><div class="sec-t">怎么排</div>
                <div class="chips" id="m-stype" role="radiogroup" aria-label="怎么排">${SCHED_TYPES.map(([v, l]) => `<button type="button" class="chip" role="radio" data-v="${v}" aria-checked="${sch0.type === v}">${esc(l)}</button>`).join('')}</div>
                <p class="note">刷酸、维 A、面膜由 App 排在哪几晚；每晚固定的每晚都出现；日常和不排不进晚间排班。</p>
                <div class="field"><span>什么时候用</span><div class="chips" id="m-time"><button type="button" class="chip" data-v="am" aria-pressed="${time0.indexOf('am') >= 0}">早上用</button><button type="button" class="chip" data-v="pm" aria-pressed="${time0.indexOf('pm') >= 0}">晚上用</button></div></div>
                <label class="field field-row"><span>每周最多几次（自动排的才看）</span><input type="text" inputmode="numeric" id="m-max" value="${esc(sch0.maxPerWeek ?? 1)}"></label>
                <label class="field field-row"><span>至少隔几天</span><input type="text" inputmode="numeric" id="m-gap" value="${esc(sch0.minDaysBetween ?? 0)}"></label>
            </div>
        </div></details>`;
    let schedTouched = false;
    openSheet({ id: 'edit-sheet', title: pid ? '编辑产品' : (prefill.name ? '添加产品（按成分表预填）' : '添加产品'), html, focus: '#m-name',
        actions: [{ label: '取消' }, { label: '保存', primary: true, keep: true, fn: ov => {
            const name = ov.querySelector('#m-name').value.trim();
            const rb = ov.querySelector('#m-role [aria-checked="true"]'), role = rb ? rb.dataset.v : '';
            if (!name) { toast('先写个名字'); ov.querySelector('#m-name').focus(); return; }
            if (!role) { toast('选一下它是什么'); return; }
            const traits = [...ov.querySelectorAll('#m-traits [aria-pressed="true"]')].map(b => b.dataset.v);
            const notes = ov.querySelector('#m-notes').value.split('\n').map(x => x.trim()).filter(Boolean);
            const pao = parseInt(ov.querySelector('#m-pao').value, 10) || 0;
            const opened = ov.querySelector('#m-open').value || '';
            const t = app.today();
            // 排法只在她手动动过时才带:没动 = 改了类别就照新类别重置、只改名字不碰排法
            let schedule;
            if (schedTouched) {
                const st = ov.querySelector('#m-stype [aria-checked="true"]'), tm = [...ov.querySelectorAll('#m-time [aria-pressed="true"]')].map(b => b.dataset.v);
                schedule = { type: st ? st.dataset.v : undefined, time: tm.length ? tm : [role === 'spf' ? 'am' : 'pm'],
                    maxPerWeek: parseInt(ov.querySelector('#m-max').value, 10) || 0, minDaysBetween: parseInt(ov.querySelector('#m-gap').value, 10) || 0 };
            }
            const saved = pid ? localEditProduct(app.store, pid, { name, role, traits, notes, paoMonths: pao, opened, schedule }, t)
                : localAddProduct(app.store, { name, role, traits, notes, paoMonths: pao, opened, schedule }, t);
            if (!saved) { toast('没存上'); return; }
            closeSheet('edit-sheet');
            if (opts.onSaved) opts.onSaved(saved.id, !pid);
            app.renderAll();
        } }],
        onMount: ov => {
            // 排法的几个控件:动过就记下(schedTouched);没动过时,换「这是什么」会让下面几项跟着新类别的默认走(存下去的也是这个)
            const setSched = (s, keepTime) => {
                ov.querySelectorAll('#m-stype .chip').forEach(x => x.setAttribute('aria-checked', x.dataset.v === s.type ? 'true' : 'false'));
                if (!keepTime) ov.querySelectorAll('#m-time .chip').forEach(x => x.setAttribute('aria-pressed', (s.time || ['pm']).indexOf(x.dataset.v) >= 0 ? 'true' : 'false'));
                ov.querySelector('#m-max').value = s.maxPerWeek ?? 1; ov.querySelector('#m-gap').value = s.minDaysBetween ?? 0;
            };
            ov.querySelectorAll('#m-role .chip').forEach(b => b.addEventListener('click', () => {
                ov.querySelectorAll('#m-role .chip').forEach(x => x.setAttribute('aria-checked', x === b ? 'true' : 'false'));
                if (!schedTouched) setSched(prod && b.dataset.v === role0 ? sch0 : defaultScheduleFor(b.dataset.v), !!prod);   // 编辑时 localEditProduct 改类别会保留早 / 晚,这里一致
            }));
            ov.querySelectorAll('#m-stype .chip').forEach(b => b.addEventListener('click', () => { schedTouched = true; ov.querySelectorAll('#m-stype .chip').forEach(x => x.setAttribute('aria-checked', x === b ? 'true' : 'false')); }));
            ov.querySelectorAll('#m-time .chip').forEach(b => b.addEventListener('click', () => { schedTouched = true; b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); }));
            ['#m-max', '#m-gap'].forEach(q => ov.querySelector(q).addEventListener('input', () => { schedTouched = true; }));
            ov.querySelectorAll('#m-traits .chip').forEach(b => b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true')));
        } });
}

// ══ 一件产品的页(#/products/item/<id>):状态、为什么、动作 ═══════════════════════════════════
// 看东西是页,不是弹层(DESIGN §2);编辑仍是弹层(自成一体、做完或取消的小任务)
const itemHref = id => '#/products/item/' + encodeURIComponent(id);
const prodOf = (W, id) => (W.products || []).find(x => x.id === id);
const itemTitle = (app, id) => { const p = prodOf(app.world(), id); return p ? p.name : '产品'; };
function itemMissing() {
    return `<section class="sec" id="pr-item-missing"><p class="lede">找不到这个产品。</p><p class="note">它可能已经用完、被删掉，或者链接是旧的。</p>
        <div class="btn-row"><a class="btn" href="#/products" id="pr-item-shelf">回货架</a></div></section>`;
}
function itemHtml(app, pid) {
    const W = app.world(), p = prodOf(W, pid);
    if (!p) return itemMissing();
    const dropped = isDropped(W, p);
    const pao = paoState(W, p), low = (W.low || []).indexOf(pid) >= 0, crit = criticalGaps(W, p);
    let lowTxt = '';
    if (low) {
        const ng = gapsIfGone(W, pid), rep = pickReplacement(W, p);
        lowTxt = ng.length ? '它一没，' + ng.map(g => g.label).join('、') + '就断了。看「要不要买」，现在买来得及。'
            : (rep && !rep.blocked ? '不用急着买：家里还有「' + rep.p.name + '」能接上' + (rep.needEnable ? '（它现在收在「不要了的」里，点「恢复」就接上）' : '') + '。' : '不用急着买：这一档没了也不影响整套方案。');
    }
    const notes = visNotes(p, W.profile).slice(0, 4);
    const tr = traitsOf(p);
    const [tone, state] = dropped ? ['hollow', p.hidden ? '不要了' : '备用'] : rowState(W, p);
    const sc = p.schedule || {}, tname = (SCHED_TYPES.find(x => x[0] === sc.type) || [])[1];
    const acts = dropped ? [['restore', '恢复', 'btn-primary']]
        : [['low', low ? '还够用' : '快用完了', 'btn'], ['out', '用完了', 'btn'], ['edit', p.role ? '编辑' : '选一下它是什么', p.role ? 'btn' : 'btn-primary'], ['drop', '不要了', 'btn']];
    if (app.ai.access() === 'on') acts.push(['ask', '问顾问', 'btn']);
    return `<section class="sec pr-item" id="pr-item" data-id="${esc(pid)}">
        <p class="note">${esc(ROLE_LABEL[p.role] || '还没选它是什么')}${W.popen[pid] ? ' · ' + esc(mdOf(W.popen[pid])) + ' 开封' : ' · 还没开封'}${tr.length ? ' · ' + esc(tr.map(traitLabel).join('、')) : ''}</p>
        <p class="prod-state pr-item-state"><i class="dot ${tone}"></i>${esc(state)}</p>
        ${tname ? `<p class="note" id="pr-item-sched">怎么排：${esc(tname)}${['am', 'pm'].filter(x => (sc.time || ['pm']).indexOf(x) >= 0).length === 2 ? ' · 早晚都用' : (sc.time || ['pm'])[0] === 'am' ? ' · 早上用' : ' · 晚上用'}${AUTO_TYPES.indexOf(sc.type) >= 0 ? ' · 每周最多 ' + (sc.maxPerWeek ?? 1) + ' 次 · 至少隔 ' + (sc.minDaysBetween ?? 0) + ' 天' : ''}</p>` : ''}
        ${pao ? `<div class="pr-warn"><span class="sec-t">保质期</span><p class="note ink">${esc(pao.msg)}</p></div>` : ''}
        ${crit.length && !low ? `<div class="pr-warn"><span class="sec-t">注意</span><p class="note ink">用完它就没有能顶替的了，「${esc(crit.map(g => g.label).join('、'))}」会断档，记得提前补。</p></div>` : ''}
        ${lowTxt ? `<p class="lede pr-low">${esc(lowTxt)}</p>` : ''}
        ${notes.length ? `<ul class="list note pr-notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        <div class="btn-row pr-item-acts">${acts.map(([a, l, c]) => `<button type="button" class="${c}" data-iact="${a}">${esc(l)}</button>`).join('')}</div></section>`;
}
function itemMount(root, app, pid) {
    ensureShopRunner(app);
    const t = app.today();
    root.querySelectorAll('[data-iact]').forEach(b => b.addEventListener('click', () => {
        const a = b.dataset.iact;
        if (a === 'low') { localToggleLow(app.store, pid, t); app.renderAll(); }
        else if (a === 'out') runOut(app, pid, true);
        else if (a === 'edit') openEditSheet(app, pid);   // 存完 → app.renderAll() 重画这一页
        else if (a === 'drop') dropSheet(app, pid, true);
        else if (a === 'restore') { localRestoreProduct(app.store, pid, t); app.renderAll(); }
        else if (a === 'ask') { const p = prodOf(app.world(), pid); if (p) askAdvisor(app, '关于「' + p.name + '」：'); }
    }));
}
// leave = 从详情页来的:用完了的产品页没了,回货架
function runOut(app, pid, leave) {
    const r = localMarkRunOut(app.store, pid, app.today());
    if (!r) return;
    app.renderAll();
    if (leave) app.back();
    const name = r.rec.name, gaps = (r.reg && r.reg.gaps) || [];
    const txt = '记了一笔空瓶' + (r.rec.weeks !== null && r.rec.weeks !== undefined ? '（开封 ' + r.rec.weeks + ' 周' + (r.rec.uses ? '，用过 ' + r.rec.uses + ' 次' : '') + '）' : '') + '。'
        + (gaps.length ? '方案缺了一环：' + gaps.map(g => g.label).join('、') + '，看「要不要买新的」。' : '方案照家里剩下的东西重排了' + (r.reg ? '，现在是 v' + r.reg.v : '') + '。');
    openSheet({ id: 'runout-sheet', title: '「' + name + '」用完了', text: txt, actions: [
        { label: '其实没用完', fn: () => { localUndoRunOut(app.store, r, app.today()); app.renderAll(); toast('「' + name + '」放回货架了，和用完之前一样'); } },
        { label: '知道了', primary: true }] });
}
function dropSheet(app, pid, leave) {
    const W = app.world(), p = (W.products || []).find(x => x.id === pid); if (!p) return;
    const why = ['不适合我', '太刺激', '送人了', '只是暂时不想用'];
    const go = w => {
        closeSheet('drop-sheet');
        const r = localDropProduct(app.store, pid, w, app.today());
        app.renderAll();
        if (leave && r) app.back();   // 不要了 → 回货架
        toast(r ? '「' + p.name + '」收进了「不要了的」' : '「' + p.name + '」没拿掉：货架记录里找不到它，刷新一下再试');
    };
    openSheet({ id: 'drop-sheet', title: '「' + p.name + '」不要了？', html: `<p class="note">它不会再排进流程，收在货架页最下面「不要了的」，随时能恢复。为什么？（选填）</p>
        <div class="chips pr-why">${why.map(w => `<button type="button" class="chip" data-why="${esc(w)}">${esc(w)}</button>`).join('')}</div>`,
        actions: [{ label: '取消' }, { label: '直接拿掉', primary: true, keep: true, fn: () => go('') }],
        onMount: ov => ov.querySelectorAll('[data-why]').forEach(b => b.addEventListener('click', () => go(b.dataset.why))) });
}

// ══ 渲染 ═══════════════════════════════════════════════════════════════════════════════
export function render(app) {
    const W = app.world();
    const live = liveShelf(W);
    const dropped = (W.products || []).filter(p => isDropped(W, p));
    const empties = emptyLogRows(W.empties, (W.products || []).concat(rawDefs(app.store).filter(x => !(W.products || []).some(p => p.id === x.id))));
    const canPhoto = app.ai.access() === 'on';
    const row = p => {
        const [tone, state] = rowState(W, p);
        return `<a class="prod" href="${itemHref(p.id)}" data-id="${esc(p.id)}"><span class="prod-role">${esc(p.role ? (hasTrait(p, 'scrub') ? '磨砂' : (ROLE_SHORT[p.role] || '')) : '未定')}</span>
            <span class="prod-main"><span class="prod-name">${esc(p.name)}</span>
                <span class="prod-sub"><span class="prod-state"><i class="dot ${tone}"></i>${esc(state)}</span><span class="meta nowrap">${esc(rowMeta(W, p))}</span></span></span></a>`;
    };
    const cons = loadConsumables(W.profile);
    const consRow = c => {
        const st = consState(c), pick = (st === 'low' || st === 'gone') ? pickFor(c.id) : null;
        const tone = st === 'gone' ? 'hollow' : st === 'low' ? 'caution' : 'ok';
        const stateTxt = st === 'gone' ? '用完了' : st === 'low' ? '快用完' : '在用';
        return `<div class="row" data-cons="${esc(c.id)}">
            <span class="row-main">
                <span class="lede">${esc(c.name)}</span>
                <span class="note"><i class="dot ${tone}"></i>${esc(stateTxt)}${c.note ? ' · ' + esc(c.note) : ''}</span>
                ${pick && (st === 'low' || st === 'gone') ? `<span class="note ink">${st === 'low' ? '快用完了，' : '用完了，'}建议买：${pick.name ? esc(pick.name) + '。' : ''}${esc(pick.why)}</span>` : ''}
            </span>
            <span class="btn-row">
                ${st === 'gone'
                    ? `<button type="button" class="btn-link" data-cact="ungone">买回来了</button>`
                    : `<button type="button" class="btn-link" data-cact="low">${st === 'low' ? '还够用' : '快用完了'}</button><button type="button" class="btn-link" data-cact="gone">用完了</button>`}
                <button type="button" class="btn-link quiet" data-cact="rm">删掉</button>
            </span>
        </div>`;
    };
    return `<div class="title-row"><h1 class="page-title" id="products-h">${esc(title)}</h1><span class="meta" id="pr-count">${live.length ? live.length + ' 支' : ''}</span></div>
        <div class="pr-top btn-row">${canPhoto ? `<button type="button" class="btn" id="pr-scan">${ico('camera')}拍产品</button>` : ''}
            <button type="button" class="${canPhoto ? 'btn-link quiet' : 'btn'}" id="pr-add">${canPhoto ? '手动添加' : ico('plus') + '添加产品'}</button></div>
        <div id="pr-label-box">${labelHtml(app, W)}</div>
        <nav class="grp nav-list" aria-label="产品">${shopNavHtml(app, W)}</nav>
        <section class="sec" id="pr-shelf">
            <div class="sec-h"><h2 class="pr-h">货架</h2><span class="meta">${live.length ? '按在流程里的位置排' : ''}</span></div>
            ${live.length ? `<div class="prods">${live.map(row).join('')}</div>` : `<div class="empty" id="pr-empty-shelf"><p class="lede">货架还是空的。</p><p class="note">先放一支洁面和一支保湿，今晚就能排。</p><div class="btn-row"><button type="button" class="btn" data-go="add">添加</button></div></div>`}
        </section>
        <section class="sec" id="pr-cons">
            <div class="sec-h"><h2 class="pr-h">日用品</h2><span class="meta">牙膏这些，用完提醒买</span></div>
            ${cons.length ? `<div class="rows">${cons.map(consRow).join('')}</div>` : `<div class="empty"><p class="note">还没有日用品。</p></div>`}
            <div class="btn-row"><button type="button" class="btn-link" id="pr-cons-add">添加日用品</button></div>
        </section>
        ${dropped.length ? `<details class="fold sec" id="pr-dropped"><summary><span class="fold-sum"><span class="lede">不要了的（${dropped.length}）</span></span></summary><div class="fold-body rows">${dropped.map(p =>
            `<div class="row"><span class="row-main"><span class="lede">${esc(p.name)}</span>${p.dropped && p.dropped.why ? `<span class="note">${esc(p.dropped.why)}</span>` : (!p.hidden ? '<span class="note">备用</span>' : '')}</span><button type="button" class="btn-link" data-restore="${esc(p.id)}">恢复</button></div>`).join('')}</div></details>` : ''}
        <details class="fold sec" id="pr-empties"><summary><span class="fold-sum"><span class="lede">空瓶记录</span>${empties.length ? `<span class="note">${empties.length} 支</span>` : ''}</span></summary><div class="fold-body">${empties.length ? `<div class="rows">${empties.map(r =>
            `<div class="row"><span class="row-main"><span class="lede">${esc(r.name)}</span><span class="meta">${esc(mdOf(r.date))} 用完${r.weeks !== null && r.weeks !== undefined ? ' · 开封 ' + r.weeks + ' 周' : ''}${r.uses ? ' · 用过 ' + r.uses + ' 次' : ''}</span></span>${(W.gone || []).indexOf(r.id) >= 0 ? `<button type="button" class="btn-link" data-ungone="${esc(r.id)}">买回来了</button>` : ''}</div>`).join('')}</div>` : '<p class="note">还没有用完的产品。用完一支点「用完了」，这里会记下开封了多久、用了几次。</p>'}</div></details>`;
}
export function mount(root, app) {
    ensureShopRunner(app);
    const t = () => app.today();
    const add = () => openAddSheet(app);
    const a = root.querySelector('#pr-add'); if (a) a.addEventListener('click', add);
    root.querySelectorAll('[data-go="add"]').forEach(b => b.addEventListener('click', add));
    const sc = root.querySelector('#pr-scan'); if (sc) sc.addEventListener('click', () => openScan(app));
    root.querySelectorAll('[data-restore]').forEach(b => b.addEventListener('click', () => { localRestoreProduct(app.store, b.dataset.restore, t()); app.renderAll(); }));
    root.querySelectorAll('[data-ungone]').forEach(b => b.addEventListener('click', () => {
        const r = localUnGone(app.store, b.dataset.ungone, t());
        app.renderAll();
        toast('「' + ((r && r.def && r.def.name) || '它') + '」放回货架了，开封日记今天');
    }));
    const cadd = root.querySelector('#pr-cons-add');
    if (cadd) cadd.addEventListener('click', () => openConsAddSheet(app));
    root.querySelectorAll('[data-cons]').forEach(rowEl => {
        rowEl.querySelectorAll('[data-cact]').forEach(b => b.addEventListener('click', () => {
            const id = rowEl.dataset.cons, act = b.dataset.cact;
            if (act === 'low') localConsToggleLow(app.store, id);
            else if (act === 'gone') localConsGone(app.store, id);
            else if (act === 'ungone') localConsUnGone(app.store, id);
            else if (act === 'rm') localConsRemove(app.store, id);
            app.renderAll();
        }));
    });
    const lb = root.querySelector('#pr-label-box');
    if (lb) bindLabel(lb, app);
    // 顾问开通状态还没核过:核完了再画一遍「要不要买」那一行的现状(不打断她)
    probeOnce(app, () => paintShop());
}
// ── 要不要买(#/products/shop):shopHtml 原样,复制清单 / 重新判断 / 局部重画都在这一页 ──
function shopPageRender(app) { return `<section class="sec" id="pr-shop" aria-live="polite">${shopHtml(app, app.world())}</section>`; }
function shopPageMount(root, app) {
    ensureShopRunner(app);
    const shop = root.querySelector('#pr-shop'); if (shop) bindShop(shop, app);
    probeOnce(app, () => paintShop());
}
export const pages = {
    shop: { title: '要不要买', render: shopPageRender, mount: shopPageMount },
    item: { title: itemTitle, render: (app, id) => itemHtml(app, id), mount: itemMount }
};
