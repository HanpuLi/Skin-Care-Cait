// ══ 照片:只存本机 IndexedDB(库 SkincarePhotos / 表 photos),不进云 ═════════════════════════════
// key = 「uid__日期」(keyPath 仍叫 'date',和 v1 同一个库、同一种 key):两个账号的照片天然隔离,换账号不删别人的。
// v2 的拍照全套分析:key = 「uid__日期__front|left|right」,下次分析拿 front 当「上次的正脸」;只有结构化结果进 sk_jrnl1 的 photoAssess。
//   2.6.0 起一次能拍很多张:同一角度的第 2 张起是 front2、left2……,近照是 near、near2……(add 自己找空位,不盖掉已有的)。
// 换账号只清「未加账号前缀的旧照片」(旧版直接清空整库 → 上一个人的照片被永久删)。
export const PHOTO_DB = 'SkincarePhotos';
export const PHOTO_VIEWS = ['front', 'left', 'right'];
export const ALL_VIEWS = PHOTO_VIEWS.concat('near');
export const VIEW_NAME = { front: '正脸', left: '左脸', right: '右脸', near: '近照' };
// 'front2' → {view:'front', n:2};认不出 → null
export function viewOf(k) { const m = /^(front|left|right|near)(\d*)$/.exec(k || ''); return m ? { view: m[1], n: +(m[2] || 1) } : null; }
// 【要紧】对外一律 resolve(true/false / 值 / null),不 reject:
//   · 连接被系统断开(iOS 后台久了)、版本变了 → db 置空,下次重开;事务开不了(InvalidStateError)→ 重开一次再试;
//   · 配额不够时事务以 abort 结束、onerror 不触发 → 接住 onabort,不然 save 永远不回来(界面会卡在「顾问在看照片」)。
export function createPhotoStore(env) {
    const idb = env.indexedDB;
    let db = null;
    const uid = () => (env.uid && env.uid()) || 'local';
    const keyOf = (date, view) => uid() + '__' + date + (view ? '__' + view : '');
    function drop() { try { if (db) db.close(); } catch (e) { } db = null; }
    function open() {
        return new Promise(res => {
            if (db) return res(db);
            if (!idb) return res(null);
            let req;
            try { req = idb.open(PHOTO_DB, 1); } catch (e) { return res(null); }
            req.onupgradeneeded = e => { const d = e.target.result; if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'date' }); };
            req.onsuccess = e => {
                db = e.target.result;
                try { db.onclose = drop; db.onversionchange = drop; } catch (x) { }
                res(db);
            };
            req.onerror = () => res(null);
            req.onblocked = () => res(null);
        });
    }
    // 开一个事务跑 fn(store, done);连接失效就重开一次再试。fail = 出错 / 中止时给的值
    async function withTx(mode, fn, fail) {
        for (let i = 0; i < 2; i++) {
            const d = await open(); if (!d) return fail;
            let tx;
            try { tx = d.transaction('photos', mode); }
            catch (e) { drop(); continue; }   // InvalidStateError:连接被断了
            return new Promise(res => {
                let out = fail, settled = false;
                const end = v => { if (!settled) { settled = true; res(v); } };
                try { fn(tx.objectStore('photos'), v => { out = v; }); } catch (e) { try { tx.abort(); } catch (x) { } return end(fail); }
                tx.oncomplete = () => end(out);
                tx.onerror = () => end(fail);
                tx.onabort = () => end(fail);
            });
        }
        return fail;
    }
    async function available() { return !!(await open()); }
    function save(date, dataUrl, view) {
        return withTx('readwrite', (st, set) => { st.put({ date: keyOf(date, view), dataUrl }); set(true); }, false);
    }
    // 再存一张:这个角度这天已经有了就往后找空位(front → front2 → front3……),不盖掉
    function add(date, dataUrl, view) {
        return withTx('readwrite', (st, set) => {
            const next = n => {
                const k = keyOf(date, view + (n > 1 ? n : '')), r = st.getKey(k);
                r.onsuccess = () => { if (r.result !== undefined) return next(n + 1); st.put({ date: k, dataUrl }); set(true); };
            };
            next(1);
        }, false);
    }
    // 这个账号的 key 找不到时依次兜:local__(以前登出 / 离线首开时按「没登录」存下的,记录其实属于这个信封)→ 裸日期(未加前缀的旧数据)
    function get(date, view) {
        const keys = [keyOf(date, view)];
        if (uid() !== 'local') keys.push('local__' + date + (view ? '__' + view : ''));
        if (!view) keys.push(date);
        return withTx('readonly', (st, set) => {
            const next = i => {
                if (i >= keys.length) return set(null);
                const r = st.get(keys[i]);
                r.onsuccess = () => { if (r.result) set(r.result.dataUrl); else next(i + 1); };
            };
            next(0);
        }, null);
    }
    // 这一天的全部 key(单张 + 各角度的每一张):「日期」到「日期__\uffff」
    const dayRange = pre => env.IDBKeyRange.bound(pre, pre + '__\uffff');
    // 删掉这个账号这一天的照片(单张 + 各角度的每一张,连同兜底读到的 local__ 那份);裸日期 key(未加前缀的旧数据)只在没登录过的设备上(uid = local)才删
    function remove(date) {
        return withTx('readwrite', (st, set) => {
            st.delete(dayRange(keyOf(date))); st.delete(dayRange('local__' + date));
            if (uid() === 'local') st.delete(date);
            set(true);
        }, false);
    }
    // 这一天的照片,按 正脸 / 左脸 / 右脸 / 近照、先拍的在前排好:[{view, n, dataUrl}]。没有正脸时,不分析只存的那张(没角度)算正脸(和 get 的兜底一样)
    async function day(date) {
        const got = {};
        const put = (pre, rows) => rows.forEach(x => { const v = String(x.date).slice(pre.length + 2); if (!(v in got)) got[v] = x.dataUrl; });
        const ok = await withTx('readonly', (st, set) => {
            const pres = [keyOf(date)].concat(uid() !== 'local' ? ['local__' + date] : []);
            pres.forEach(pre => { const r = st.getAll(dayRange(pre)); r.onsuccess = () => put(pre, r.result || []); });
            const b = st.get(date); b.onsuccess = () => { if (b.result && !('' in got)) got[''] = b.result.dataUrl; };
            set(true);
        }, false);
        if (!ok) return [];
        if (got[''] && !got.front) got.front = got[''];
        return Object.keys(got).map(k => Object.assign({ dataUrl: got[k] }, viewOf(k))).filter(x => x.view)
            .sort((a, b) => ALL_VIEWS.indexOf(a.view) - ALL_VIEWS.indexOf(b.view) || a.n - b.n);
    }
    // 这个账号在这台设备上的全部照片 {日期[__视角]: dataUrl}(local__ 的也算,本账号的优先);存储打不开 → null(和「确实没有照片」的 {} 区分开)
    function all() {
        const mine = uid() + '__';
        return withTx('readonly', (st, set) => {
            const r = st.getAll();
            r.onsuccess = () => {
                const out = {};
                (r.result || []).forEach(x => { const k = String(x.date); if (mine !== 'local__' && k.indexOf('local__') === 0 && !(k.slice(7) in out)) out[k.slice(7)] = x.dataUrl; });
                (r.result || []).forEach(x => { const k = String(x.date); if (k.indexOf(mine) === 0) out[k.slice(mine.length)] = x.dataUrl; });
                set(out);
            };
        }, null);
    }
    // 认领了本机没登录时攒的记录:local__ 的照片改 key 搬进这个账号(已有同名的不覆盖)
    function adoptLocal(to) {
        if (!to || to === 'local') return Promise.resolve(false);
        return withTx('readwrite', (st, set) => {
            const r = st.getAll();
            r.onsuccess = () => (r.result || []).forEach(x => {
                const k = String(x.date); if (k.indexOf('local__') !== 0) return;
                const nk = to + '__' + k.slice(7);
                const g = st.get(nk);
                g.onsuccess = () => { if (!g.result) st.put({ date: nk, dataUrl: x.dataUrl }); st.delete(k); };
            });
            set(true);
        }, false);
    }
    function clearLegacyUnprefixed() {
        return withTx('readwrite', st => {
            const r = st.getAllKeys();
            r.onsuccess = () => (r.result || []).forEach(k => { if (String(k).indexOf('__') === -1) st.delete(k); });
        }, undefined);
    }
    return { open, available, save, add, get, day, remove, all, adoptLocal, clearLegacyUnprefixed, keyOf };
}
