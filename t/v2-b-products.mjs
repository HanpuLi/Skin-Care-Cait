// B 路 · 产品页(无头 Chrome,假顾问后端,不花钱):
//   货架按角色排、状态点(只用 ok / caution / 空心)、开封几周、保质期;猛酸「先不排」、被安全闸拦着的写明为什么;
//   用完了 / 买回来了 / 快用完了走 ai/apply.js 的 local* 入口(空瓶记录、方案重出一版、触发「要不要买」);不要了 / 恢复;
//   添加:先选「这是什么」(不默认成保湿)/ 拍产品(一张接一张、相册多选,最多 10 张;删一张、超上限、读不出来、断网失败照片都在)
//     → /api/vision 一次发完 → 认出几件给几件、同一件合成一件 → 每件她确认才入库 → 能撤销;
//   要不要买新的:第一次打开不调、点了才判断、按紧急程度分组、链接只认 https、这些不用买;本机操作后防抖判断一次、签名没变不重调、
//   同步来的只标「可能过时」;出错 / 没开通退回离线清单;结果按账号存本机(sk_ai_shop1,不进云)。
//   跑:node t/v2-b-products.mjs [块名关键词]
import path from 'node:path';
import { run, tab, click, log, sleep, DATA, ENV, text, has, design, setFile, ROOT } from './v2-b-lib.mjs';

const rows = p => p.eval(`return [...document.querySelectorAll('#pr-shelf .prod')].map(b=>({id:b.dataset.id,role:b.querySelector('.prod-role').textContent,name:b.querySelector('.prod-name').textContent,
    dot:(b.querySelector('.dot').className.split(' ')[1]||''),state:b.querySelector('.prod-state').textContent,meta:b.querySelector('.meta').textContent}))`);
const row = async (p, id) => (await rows(p)).find(r => r.id === id) || null;
const sheetBtn = (p, id, label) => p.eval(`const b=[...document.querySelectorAll('#${id} button')].find(x=>x.textContent===${JSON.stringify(label)});if(!b)return false;b.click();return true`);
// 详情是页(#/products/item/<id>),不是弹层:页上的按钮 / 回货架
const itemBtn = (p, label) => p.eval(`const b=[...document.querySelectorAll('#pr-item button')].find(x=>x.textContent===${JSON.stringify(label)});if(!b)return false;b.click();return true`);
const hashOf = p => p.eval(`return location.hash`);
const back = async p => { await p.eval(`const b=document.querySelector('#products [data-back]');if(b)b.click();return 1`); await sleep(350); };
// 在某件产品的详情页点一个按钮,再回产品首页(点当前 tab = 回首页)
const itemDo = async (p, id, label, ms = 120) => { await tab(p, 'products', 150); await click(p, `#pr-shelf .prod[data-id=${id}]`, 150); await itemBtn(p, label); await sleep(ms); await tab(p, 'products', 150); };
// 拍产品:三张能认出不同的图 + 一个不是图的文件;scan = 打开弹层、从相册选这几张、点「认这 n 张」
const PICS = ['icon-192.png', 'icon-512.png', 'icon-180.png'].map(f => path.join(ROOT, f)), BAD = path.join(ROOT, 'package.json');
const scan = async (p, files) => { await click(p, '#pr-scan', 200); const n = await p.eval(`return document.querySelectorAll('#scan-dyn .shot').length`); await setFile(p, '#scan-lib', files);
    await p.waitFor(`document.querySelectorAll('#scan-dyn .shot').length===${n + files.length} && !document.getElementById('scan-go').disabled`, 6000); await click(p, '#scan-go', 100); };
const scanView = p => p.eval(`const q=s=>document.querySelector(s),im=[...document.querySelectorAll('#scan-dyn .shot img')];return {n:im.length,lens:im.map(x=>x.src.length),nos:[...document.querySelectorAll('#scan-dyn .shot .meta')].map(x=>x.textContent),
    cam:(q('#scan-cam-t')||{}).textContent||'',go:(q('#scan-go')||{}).textContent||'',count:(q('#scan-count')||{}).textContent||'',msg:(q('#scan-msg')||{}).textContent||'',camOff:q('#scan-cam').disabled,libOff:q('#scan-lib').disabled}`);
const labelView = p => p.eval(`const b=document.getElementById('pr-label-box');return {t:b.innerText,unused:b.querySelectorAll('.pr-label>.shots .shot').length,items:[...b.querySelectorAll('.pr-lbl')].map(x=>({t:x.innerText,pics:x.querySelectorAll('.shot').length,
    ok:!!x.querySelector('[data-lbl=ok]'),undo:!!x.querySelector('[data-lbl=undo]')}))}`);
const goShop = async p => { await click(p, '#pr-go-shop', 300); };   // 首页「要不要买」那一行 → #/products/shop
const shopView = p => p.eval(`const q=s=>document.querySelector(s),qa=s=>[...document.querySelectorAll(s)];return {st:(q('#pr-shop-st')||{}).textContent||'',redo:(q('#pr-shop-redo')||{}).textContent||'',
    off:!!q('#pr-shop-off'),groups:qa('#pr-shop-list .shop-g').map(g=>g.dataset.urg+':'+g.querySelectorAll('.shop-it').length),links:qa('#pr-shop-list .picks a').map(a=>a.getAttribute('href')),
    skip:(q('#pr-shop-skip')||{}).innerText||'',sum:(q('.pr-shop-sum')||{}).textContent||'',meta:(q('#pr-shop-meta')||{}).textContent||''}`);

await run('v2-b-products', [
    ['货架 · 状态点 / 开封 / 保质期 / 猛酸', async ({ S, open }) => {
        const p = await open({ seed: 'full', after: `localStorage.setItem('sk_popen1',JSON.stringify({votary:__d(-7*30),lacura:__d(-7*9)}));localStorage.setItem('sk_low1',JSON.stringify(['sunscreen']))` });
        await tab(p, 'products', 300);
        const r = await rows(p);
        S.ok(r.length >= 10 && r.every(x => x.role && x.name && x.state), '货架一行一件:角色、名字、状态', r.length);
        const order = ['卸妆', '洁面', '刷酸', '面膜', '磨砂', '精华', '眼部', '保湿', '修护', '防晒'];
        const idx = r.map(x => order.indexOf(x.role === '磨砂' ? '面膜' : x.role)).filter(i => i >= 0);
        S.ok(idx.every((v, i, a) => i === 0 || v >= a[i - 1]), '按在流程里的位置排(卸妆 → 洁面 → 酸 … → 防晒)', r.map(x => x.role));
        const gg = await row(p, 'goodGenes');
        S.ok(gg && gg.dot === 'hollow' && /先不排 · 猛酸/.test(gg.state), '猛酸:空心点「先不排 · 猛酸，皮肤连续稳 4 周后再评估」', gg);
        const vt = await row(p, 'votary');
        S.ok(vt && vt.dot === 'caution' && vt.state === '过了保质期' && /开封 30 周/.test(vt.meta), '保质期过了:caution 点 + 开封几周', vt);
        const sun = await row(p, 'sunscreen');
        S.ok(sun && sun.dot === 'caution' && sun.state === '快用完', '标了快用完:caution 点「快用完」', sun);
        const lc = await row(p, 'lacura');
        S.ok(lc && /开封 9 周/.test(lc.meta) && lc.dot === 'ok', '在用的:ok 点 + 开封几周', lc);
        S.ok(r.every(x => ['ok', 'caution', 'hollow'].indexOf(x.dot) >= 0), '状态点只用 ok / caution / 空心(不用红)', r.map(x => x.dot));
        const pr = await design(p, '#products');
        S.ok(!pr.emoji.length && pr.minFs >= 12 && !pr.lowCr.length && !pr.smallN && !pr.styleAttrs.length && pr.red === 0, '纸墨:0 emoji、字号、对比度、触控 ≥44、没有 style=、不用红', pr);
        S.ok(await p.eval(`const a=document.querySelector('#pr-go-shop');return !!a&&a.tagName==='A'&&a.getAttribute('href')==='#/products/shop'&&!document.getElementById('pr-shop')`) && /缺|没有要买|快用完/.test(await text(p, '#pr-go-shop')), '首页只有一行「要不要买」(→ 二级页,带现状一句),没有整块清单', await text(p, '#pr-go-shop'));
        S.ok(await p.eval(`return [...document.querySelectorAll('#pr-shelf a.prod')].length===document.querySelectorAll('#pr-shelf .prod').length&&[...document.querySelectorAll('#pr-shelf .prod')].every(a=>/^#\\/products\\/item\\/./.test(a.getAttribute('href')))`), '货架每一行都是链接(#/products/item/<id>)');
        await goShop(p);
        const sv = await shopView(p);
        S.ok(sv.off && !sv.redo && /离线判断/.test(sv.st) && /#\/products\/shop$/.test(await hashOf(p)), '没登录:要不要买(#/products/shop)= 离线清单(engine/needs),没有「让顾问判断」', sv);
        const ps = await design(p, '#products');
        S.ok(!ps.emoji.length && !ps.lowCr.length && !ps.smallN && !ps.styleAttrs.length && ps.red === 0, '「要不要买」页:对比度、触控 ≥44、没有 style=、不用红', ps);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['用完了 / 买回来了 / 快用完了 / 不要了 / 恢复', async ({ S, open }) => {
        const p = await open({ seed: 'full', after: `localStorage.setItem('sk_popen1',JSON.stringify({cicaplast:__d(-7*20)}))` });
        await tab(p, 'products', 300);
        const v0 = await p.eval(`return (${DATA}.sk_regimen1||[]).length`);
        await click(p, '#pr-shelf .prod[data-id=cicaplast]', 200);
        S.ok(await has(p, '#pr-item') && /开封/.test(await text(p, '#pr-item')) && /#\/products\/item\/cicaplast$/.test(await hashOf(p)), '点一件:进详情页,页上写开封日期、特性');
        await itemBtn(p, '用完了'); await sleep(500);
        const d = await p.eval(`const d=${DATA};return {em:d.sk_empty1,gone:d.sk_gone1,reg:d.sk_regimen1,rev:${ENV}.rev,sheet:(document.getElementById('runout-sheet')||{}).innerText||''}`);
        S.ok(d.em.cicaplast && d.em.cicaplast[0].weeks === 20 && d.gone.indexOf('cicaplast') >= 0, '用完了:记一笔空瓶(开封 20 周)、从货架拿掉', d.em);
        S.ok(d.reg.length === v0 + 1 && /用完了：Cicaplast/.test(d.reg[d.reg.length - 1].reason), '方案照剩下的东西重出一版(localMarkRunOut)', d.reg.slice(-1)[0].reason);
        S.ok(/记了一笔空瓶/.test(d.sheet) && !(await row(p, 'cicaplast')), 'sheet 说清楚记了什么、方案怎么变;货架上没了它(用完了 → 回货架)', d.sheet);
        await sheetBtn(p, 'runout-sheet', '知道了'); await sleep(200);
        await p.eval(`document.getElementById('pr-empties').open=true;return 1`);
        S.ok(/Cicaplast/.test(await text(p, '#pr-empties')) && await has(p, '#pr-empties [data-ungone=cicaplast]'), '空瓶记录里有它 +「买回来了」');
        await click(p, '#pr-empties [data-ungone=cicaplast]', 300);
        const d2 = await p.eval(`const d=${DATA};return {gone:d.sk_gone1,open:d.sk_popen1.cicaplast,today:__d(0)}`);
        S.ok(d2.gone.indexOf('cicaplast') < 0 && d2.open === d2.today && !!(await row(p, 'cicaplast')), '买回来了:回到货架,开封日记今天(localUnGone)', d2);
        // 快用完了 / 还够用
        await click(p, '#pr-shelf .prod[data-id=lacura]', 200);
        await itemBtn(p, '快用完了'); await sleep(200);
        await back(p);
        S.ok((await p.eval(`return ${DATA}.sk_low1`)).indexOf('lacura') >= 0 && (await row(p, 'lacura')).state === '快用完', '快用完了:sk_low1 + 行上「快用完」(localToggleLow)');
        await click(p, '#pr-shelf .prod[data-id=lacura]', 200);
        S.ok(/不用急着买|就断了/.test(await text(p, '#pr-item')), '快用完的那件:详情页里说要不要急着补(家里有没有能接班的)');
        await itemBtn(p, '还够用'); await sleep(200);
        S.ok((await p.eval(`return ${DATA}.sk_low1`)).indexOf('lacura') < 0, '还够用:撤掉快用完');
        // 不要了 → 恢复
        await back(p);
        await click(p, '#pr-shelf .prod[data-id=sebagh]', 200);
        await itemBtn(p, '不要了'); await sleep(200);
        await p.eval(`document.querySelector('#drop-sheet [data-why="太刺激"]').click();return 1`); await sleep(500);
        S.ok(await has(p, '#pr-shelf') && !(await has(p, '#pr-item')) && /#\/products$/.test(await hashOf(p)), '不要了 → 回货架(不停在已经不在货架上的那页)');
        const dr = await p.eval(`const x=(${DATA}.sk_proddefs1||[]).find(p=>p.id==='sebagh');const f=document.getElementById('pr-dropped');if(f)f.open=true;return {hidden:x&&x.hidden,why:x&&x.dropped&&x.dropped.why,txt:f?f.innerText:''}`);
        S.ok(dr.hidden && dr.why === '太刺激' && /Sebagh/.test(dr.txt) && /太刺激/.test(dr.txt) && !(await row(p, 'sebagh')), '不要了:收进「不要了的」,原因(选填)记下给顾问看', dr);
        await p.eval(`document.getElementById('pr-dropped').open=true;document.querySelector('#pr-dropped [data-restore=sebagh]').click();return 1`); await sleep(300);
        S.ok(!!(await row(p, 'sebagh')), '恢复:回到货架');
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['添加 · 手动(先选这是什么)', async ({ S, open }) => {
        const p = await open({ seed: 'full' });
        await tab(p, 'products', 300);
        const n0 = (await rows(p)).length;
        await click(p, '#pr-add', 200);
        const roles = await p.eval(`return [...document.querySelectorAll('#add-sheet [data-role]')].map(b=>b.textContent)`);
        S.ok(roles.length >= 10 && roles.includes('保湿') && roles.includes('刷酸'), '添加:先选「这是什么」', roles);
        await click(p, '#add-sheet [data-role=moist]', 200);
        S.ok(await p.eval(`return document.querySelector('#m-role [data-v=moist]').getAttribute('aria-checked')==='true'`), '编辑 sheet 里角色已经选好');
        await p.eval(`document.querySelector('#edit-sheet .pr-adv').open=true;return 1`);
        const pe = await design(p, '#edit-sheet');
        S.ok(!pe.emoji.length && !pe.lowCr.length && !pe.inputsLt16 && !pe.smallN && !pe.styleAttrs.length, '编辑 sheet:输入框 16px、触控 ≥44、对比度、没有 style=', pe);
        await p.eval(`[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(200);
        S.ok(await has(p, '#edit-sheet') && /先写个名字/.test(await text(p, '#sync-toast-el')), '没写名字:不存,吐司提醒');
        await p.eval(`document.getElementById('m-name').value='测试保湿乳';document.querySelector('#m-traits [data-v=light]').click();[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(300);
        const d = await p.eval(`const d=${DATA};const x=(d.sk_proddefs1||[]).find(p=>p.name==='测试保湿乳');return {x,open:x&&d.sk_popen1[x.id],today:__d(0),st:x&&d.sk_prods1[x.id]}`);
        S.ok(d.x && /^custom_/.test(d.x.id) && d.x.role === 'moist' && d.x.addedOn === d.today && d.open === d.today && JSON.stringify(d.x.traits) === '["light"]' && d.st === 'active', '存进货架:custom_ id、角色、特性、开封日 = 今天、状态启用(格式和 v1 一样)', d);
        const r = await row(p, d.x.id);
        S.ok((await rows(p)).length === n0 + 1 && r && /试用期还剩 3 晚/.test(r.state), '货架多一件,标「新加的 · 试用期还剩 3 晚」', r);
        // 认不出角色的不兜底成保湿:直接打开编辑、不选角色存不进去
        await click(p, '#pr-add', 200);
        await click(p, '#add-sheet [data-role=acid]', 200);
        await p.eval(`document.querySelectorAll('#m-role .chip').forEach(c=>c.setAttribute('aria-checked','false'));document.getElementById('m-name').value='某个不知道是什么的';[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(200);
        S.ok(/选一下它是什么/.test(await text(p, '#sync-toast-el')) && !(await p.eval(`return (${DATA}.sk_proddefs1||[]).some(p=>p.name==='某个不知道是什么的')`)), '没选「这是什么」:不存(不默认成保湿)');
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['拍产品 · 一张接一张、相册多选、删一张、超上限、读不出来的,都说清楚', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await tab(p, 'products', 400);
        S.ok(/拍产品/.test(await text(p, '#pr-scan')) && /手动添加/.test(await text(p, '#pr-add')), '开通了:顶上「拍产品」+「手动添加」');
        await click(p, '#pr-scan', 200);
        const at = await p.eval(`const c=document.getElementById('scan-cam'),l=document.getElementById('scan-lib');return {cap:c.getAttribute('capture'),cm:c.multiple,lm:l.multiple,lc:l.hasAttribute('capture'),t:document.getElementById('scan-sheet').innerText}`);
        S.ok(at.cap === 'environment' && !at.cm && at.lm && !at.lc, '「拍一张」直接开后置相机,「从相册选」能多选', at);
        S.ok(/正面一张、背面成分表一张/.test(at.t) && /几件一起拍/.test(at.t) && /最多 10 张/.test(at.t) && /拍一张/.test(at.t), '写明一件能拍几面、几件能一起拍、最多 10 张', at.t);
        for (let i = 1; i <= 3; i++) {
            await setFile(p, '#scan-cam', PICS[i - 1]);
            await p.waitFor(`document.querySelectorAll('#scan-dyn .shot').length===${i}`, 4000);
        }
        const s3 = await scanView(p);
        S.ok(s3.n === 3 && s3.cam === '再拍一张' && s3.go === '认这 3 张' && /3 张 · 还能加 7 张/.test(s3.count) && s3.nos.join() === '1,2,3', '连着拍三张:都在,按钮换成「再拍一张」,缩略图标着第几张', s3);
        const second = await p.eval(`return document.querySelectorAll('#scan-dyn .shot img')[1].src.length`);
        await click(p, '#scan-dyn .shot:nth-child(2) .shot-x', 150);
        const s2 = await scanView(p);
        S.ok(s2.n === 2 && !s2.lens.includes(second) && s2.go === '认这 2 张', '删掉第 2 张:只少那一张', { s2, second });
        await setFile(p, '#scan-lib', [PICS[0], PICS[1], PICS[2], BAD]);
        await p.waitFor(`/读不出来/.test((document.getElementById('scan-msg')||{}).textContent||'')`, 5000);
        const s5 = await scanView(p);
        S.ok(s5.n === 5 && /有 1 张读不出来，没加进来/.test(s5.msg), '相册一次选 4 张、其中 1 张不是图:收 3 张,说清楚少了哪一张', s5);
        await setFile(p, '#scan-lib', Array.from({ length: 8 }, (_, i) => PICS[i % 3]));
        await p.waitFor(`document.querySelectorAll('#scan-dyn .shot').length===10 && /没加进来/.test((document.getElementById('scan-msg')||{}).textContent||'')`, 6000);
        const s10 = await scanView(p);
        S.ok(s10.n === 10 && /一次最多 10 张，多出来的 3 张没加进来/.test(s10.msg) && s10.camOff && s10.libOff && /满了/.test(s10.count) && s10.go === '认这 10 张', '再选 8 张:收到 10 张为止,说多出来 3 张没加;两个按钮停用', s10);
        await click(p, '#scan-dyn .shot:nth-child(10) .shot-x', 150);
        const s9 = await scanView(p);
        S.ok(s9.n === 9 && !s9.camOff && !s9.libOff && !s9.msg, '删一张:又能加了', s9);
        const pr = await design(p, '#scan-sheet .sheet');
        S.ok(!pr.emoji.length && pr.minFs >= 12 && !pr.lowCr.length && !pr.smallN && !pr.styleAttrs.length && pr.red === 0, '纸墨:字号、对比度、触控 ≥44(删除键也是)、没有 style=', pr);
        // 关掉弹层:照片不丢,页面上写着还没认;换页回来也在
        await click(p, '#scan-sheet .sheet-x', 200);
        S.ok(/拍了 9 张，还没认/.test(await text(p, '#pr-label-box')), '没认就关掉:产品页写着「拍了 9 张，还没认」', await text(p, '#pr-label-box'));
        await tab(p, 'record', 200); await tab(p, 'products', 300);
        await click(p, '#pr-label-box [data-lbl=open]', 200);
        S.ok((await scanView(p)).n === 9, '「接着拍」:9 张都还在');
        S.ok((await log(p, '/api/vision')) === 0, '到这里一次都没发出去');
        await click(p, '#scan-sheet .sheet-x', 200);
        await click(p, '#pr-label-box [data-lbl=drop]', 200);
        S.ok(!(await text(p, '#pr-label-box')).trim(), '「不要了」:清掉', await text(p, '#pr-label-box'));
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['拍产品 · 一次发完 → 认出几件给几件 → 都入库(方案只出一版)→ 单件撤销', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await tab(p, 'products', 400);
        await p.eval(`__AIF.vision={products:[{name:'CeraVe 保湿乳',role:'保湿',traits:['light','calm','bogus'],photos:[1,3],note:'含神经酰胺'},{name:'Northmoss 8%杏仁酸精华',role:'去角质',traits:['gentle-exfo','fragranced'],photos:[2],note:''},
            {name:'',role:'精华',traits:[],photos:[4],note:'只看得到成分表'}],unused:[5],note:'第 5 张是牙膏，没列。'};__AIF.visionMs=600;return 1`);
        const n0 = (await rows(p)).length, v0 = await p.eval(`return ((${DATA}.sk_regimen1||[]).slice(-1)[0]||{}).v||0`);
        await scan(p, [PICS[0], PICS[1], PICS[2], PICS[0], PICS[1]]);
        const busy = await text(p, '#pr-label-box');
        S.ok(/在认这 5 张照片/.test(busy) && !(await has(p, '#scan-sheet')), '发出去以后弹层收起,页面上写着在认几张', busy);
        await p.waitFor(`!!document.querySelector('#pr-label-box [data-lbl=ok]')`, 6000);
        const b = await p.eval(`const l=(__AIF.log||[]).filter(x=>x.p==='/api/vision');const b=l[0].body;return {calls:l.length,mode:b.mode,n:b.images.length,jpeg:b.images.every(x=>/^data:image\\/jpeg;base64,/.test(x)&&x.length<=1000000),single:'image' in b,ctx:!!(b.context&&b.context.products)}`);
        S.ok(b.calls === 1 && b.mode === 'read_label' && b.n === 5 && b.jpeg && !b.single && b.ctx, '/api/vision:5 张压成 JPEG 一次发完(单张 ≤100 万字符)+ context', b);
        const L = await labelView(p);
        S.ok(L.items.length === 3 && L.items[0].pics === 2 && L.items[1].pics === 1 && /认出 3 件/.test(L.t), '认出 3 件给 3 件;同一件的两张合成一件、摆着它用到的照片', L);
        S.ok(/轻薄 · 镇静/.test(L.items[0].t) && /新的一支/.test(L.items[0].t) && /含神经酰胺/.test(L.items[0].t) && !/bogus/.test(L.t), '每件写认成什么、特性(只认词表里的)、会怎么入库、顾问说', L.items[0].t);
        S.ok(!L.items[2].ok && L.items[0].ok && /没认出名字/.test(L.items[2].t) && /补上名字，再入库/.test(L.items[2].t), '没认出名字的那件:不能直接入库,让她补', L.items[2]);
        S.ok(/第 5 张是牙膏/.test(L.t) && L.unused === 1, '没认出产品的那张说清楚,也把那张摆出来', L);
        S.ok((await rows(p)).length === n0, '没点入库之前货架不动');
        const pr = await design(p, '#pr-label-box');
        S.ok(!pr.emoji.length && pr.minFs >= 12 && !pr.lowCr.length && !pr.smallN && !pr.styleAttrs.length && pr.red === 0, '纸墨:字号、对比度、触控 ≥44', pr);
        S.ok(/都入库（2 件）/.test(L.t), '「都入库」只算能入库的 2 件', L.t);
        await click(p, '#pr-label-box [data-lbl=all]', 400);
        const d = await p.eval(`const d=${DATA};const f=n=>(d.sk_proddefs1||[]).find(x=>x.name===n);const h=d.sk_regimen1||[];return {a:f('CeraVe 保湿乳'),b:f('Northmoss 8%杏仁酸精华'),v:(h.slice(-1)[0]||{}).v,why:(h.slice(-1)[0]||{}).reason}`);
        S.ok(d.a && d.a.role === 'moist' && JSON.stringify(d.a.traits) === '["light","calm"]' && d.b && d.b.role === 'acid' && d.a.id !== d.b.id && (await rows(p)).length === n0 + 2, '两件都进货架(角色 + 特性),没有重复', d);
        S.ok(d.v === v0 + 1 && /CeraVe 保湿乳/.test(d.why) && /Northmoss/.test(d.why), '一次放两件:方案只重出一版,原因里两件都写', { v0, v: d.v, why: d.why });
        const L2 = await labelView(p);
        S.ok(L2.items[0].undo && L2.items[1].undo && /认出 3 件/.test(L2.t) && !L2.items[2].undo, '入库的两件各有「撤销」,没处理的那件还留着', L2);
        await click(p, '#pr-label-box .pr-lbl[data-i="0"] [data-lbl=undo]', 300);
        S.ok(!(await p.eval(`return (${DATA}.sk_proddefs1||[]).some(x=>x.name==='CeraVe 保湿乳')`)) && (await p.eval(`return (${DATA}.sk_proddefs1||[]).some(x=>x.name==='Northmoss 8%杏仁酸精华')`)) && /CeraVe 保湿乳 已撤销/.test((await labelView(p)).t), '撤销一件:只拿掉那一件(连同开封日),另一件不动');
        await click(p, '#pr-label-box .pr-lbl[data-i="2"] [data-lbl=edit]', 300);
        await p.eval(`document.getElementById('m-name').value='自己补的精华';[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(300);
        S.ok(await p.eval(`return (${DATA}.sk_proddefs1||[]).some(x=>x.name==='自己补的精华'&&x.role==='serum')`) && /自己补的精华 加进货架了/.test((await labelView(p)).t), '「读错了，改一下」:补上名字再入库');
        await click(p, '#pr-label-box [data-lbl=close]', 200);
        S.ok(!(await text(p, '#pr-label-box')).trim(), '都处理完:「收起」');
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['拍产品 · 断网 / 出错:照片还在,能再试、能换掉那一张;没认出来也不丢', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await tab(p, 'products', 400);
        await p.eval(`__AIF.mode='down';return 1`);
        await scan(p, PICS);
        await p.waitFor(`/没认成/.test(document.getElementById('pr-label-box').innerText)`, 6000);
        let t = await text(p, '#pr-label-box');
        S.ok(/没认成：顾问暂时连不上/.test(t) && /3 张照片都还在/.test(t), '断网:说没认成、3 张照片都还在', t);
        await click(p, '#pr-label-box [data-lbl=open]', 200);
        S.ok((await scanView(p)).n === 3, '「看照片」:三张原样在');
        await click(p, '#scan-sheet .sheet-x', 200);
        await p.eval(`__AIF.mode='on';__AIF.visionErr='第 3 张照片打不开，删掉或换一张再试。';return 1`);
        await click(p, '#pr-label-box [data-lbl=open]', 150); await click(p, '#scan-go', 300);
        await p.waitFor(`/第 3 张照片打不开/.test(document.getElementById('pr-label-box').innerText)`, 6000);
        await click(p, '#pr-label-box [data-lbl=open]', 150); await click(p, '#scan-dyn .shot:nth-child(3) .shot-x', 150);
        await p.eval(`delete __AIF.visionErr;__AIF.vision={products:[],unused:[1,2],note:'拍的是桌面。'};return 1`);
        await click(p, '#scan-go', 300);
        await p.waitFor(`/没认出护肤品/.test(document.getElementById('pr-label-box').innerText)`, 6000);
        t = await text(p, '#pr-label-box');
        S.ok(/没认出护肤品：拍的是桌面/.test(t) && /2 张照片都还在/.test(t), '删掉打不开的那张再认;一件都没认出来:说为什么,照片还在', t);
        await p.eval(`__AIF.vision={products:[{name:'CeraVe 保湿乳',role:'保湿',traits:['light'],photos:[1,2],note:''}],unused:[],note:''};return 1`);
        await click(p, '#pr-label-box [data-lbl=retry]', 300);
        await p.waitFor(`!!document.querySelector('#pr-label-box [data-lbl=ok]')`, 6000);
        const n = await p.eval(`return (__AIF.log||[]).filter(x=>x.p==='/api/vision').map(x=>x.body.images.length)`);
        S.ok(n[n.length - 1] === 2 && !/照片都还在/.test(await text(p, '#pr-label-box')), '「再试一次」:用同一批照片再发,认成了就清掉', n);
        // 还没确认就又拍一批:上一批没确认的留着,同一件并进去,不变成两条
        await p.eval(`__AIF.vision={products:[{name:'cerave  保湿乳',role:'',traits:['calm'],photos:[1],note:'背面'},{name:'Votary Super Seed 面油',role:'面油',traits:['oil-based'],photos:[2],note:''}],unused:[],note:''};return 1`);
        await scan(p, [PICS[0], PICS[1]]);
        await p.waitFor(`document.querySelectorAll('#pr-label-box .pr-lbl').length===2`, 6000);
        const L = await labelView(p);
        S.ok(/CeraVe 保湿乳/.test(L.items[0].t) && /轻薄 · 镇静/.test(L.items[0].t) && L.items[0].pics === 3 && /面油/.test(L.items[1].t), '又拍一批:还没确认的留着,同一件并成一条(特性和照片合起来)', L);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['拍产品 · 家里已有的补特性;只拍了正面不清掉她标过的;两件像同一支时不写进同一支', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await tab(p, 'products', 400);
        const traits = () => p.eval(`return ((${DATA}.sk_proddefs1||[]).find(x=>x.id==='cicaplast')||{}).traits`);
        const one = async v => { await p.eval(`__AIF.vision=${JSON.stringify(v)};return 1`); await scan(p, [PICS[0]]); await p.waitFor(`!!document.querySelector('#pr-label-box [data-lbl=ok]')`, 6000); };
        await one({ products: [{ name: 'Cicaplast B5 修护霜', role: '修护', traits: ['calm'], photos: [1], note: '' }], unused: [], note: '' });
        S.ok(/家里已经有这支/.test(await text(p, '#pr-label-box')) && !(await has(p, '#pr-label-box [data-lbl=all]')), '认出是货架上那支:说会把特性补进去;只有一件就没有「都入库」');
        await click(p, '#pr-label-box [data-lbl=ok]', 300);
        const c1 = await traits();
        await one({ products: [{ name: 'Cicaplast B5 修护霜', role: '修护', traits: [], photos: [1], note: '没拍到成分表' }], unused: [], note: '' });
        S.ok(/没有要补的/.test(await text(p, '#pr-label-box')), '没读出特性:写明没有要补的');
        await click(p, '#pr-label-box [data-lbl=ok]', 300);
        const c2 = await traits();
        S.ok(JSON.stringify(c1) === '["calm"]' && JSON.stringify(c2) === '["calm"]' && !(await has(p, '#pr-label-box [data-lbl=undo]')), '只拍了正面:原来的特性一个不动,也没有可撤销的', { c1, c2 });
        await one({ products: [{ name: 'Cicaplast B5 修护霜 SPF50', role: '防晒', traits: ['light'], photos: [1], note: '' }, { name: 'Cicaplast B5 修护霜', role: '修护', traits: ['calm', 'occlusive'], photos: [1], note: '' }], unused: [], note: '' });
        const L = await labelView(p);
        S.ok(/新的一支/.test(L.items[0].t) && /家里已经有这支/.test(L.items[1].t), '两件名字像同一支:一模一样的那件对上货架,另一件当新的', L);
        await click(p, '#pr-label-box .pr-lbl[data-i="0"] [data-lbl=skip]', 200);
        S.ok(/没加/.test((await labelView(p)).items[0].t), '「这件不加」:收成一行');
        await click(p, '#pr-label-box .pr-lbl[data-i="1"] [data-lbl=ok]', 300);
        await click(p, '#pr-label-box .pr-lbl[data-i="1"] [data-lbl=undo]', 300);
        S.ok(JSON.stringify(await traits()) === '["calm"]' && !(await p.eval(`return (${DATA}.sk_proddefs1||[]).some(x=>x.name==='Cicaplast B5 修护霜 SPF50')`)), '补特性 → 撤销:换回改之前;不加的那件没进货架', await traits());
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['拍产品 · 别处的入口:「手动添加」里、顾问的「拍什么？」', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await tab(p, 'products', 400);
        await click(p, '#pr-add', 200); await click(p, '#add-photo', 200);
        S.ok(await has(p, '#scan-sheet') && !(await has(p, '#add-sheet')), '添加产品 → 「拍产品，自动认是什么」:打开同一个弹层');
        await click(p, '#scan-sheet .sheet-x', 150);
        await tab(p, 'advisor', 400); await click(p, '#adv-cam', 200);
        S.ok(/拍产品，认是什么/.test(await text(p, '#adv-photo')), '顾问页「拍什么？」里有拍产品', await text(p, '#adv-photo'));
        await click(p, '#adv-ph-label', 300);
        S.ok(await has(p, '#scan-sheet') && /#\/products/.test(await hashOf(p)), '点了:到产品页,打开同一个弹层', await hashOf(p));
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['320 宽 · 拍产品:顾问说里的长网址和缩略图都不撑出横向滚动', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true, width: 320 });
        await tab(p, 'products', 400);
        await p.eval(`__AIF.vision={products:[{name:'CeraVe 保湿乳',role:'保湿',traits:['light'],photos:[1,2,3,4,5,6,7],note:'成分说明见 https://www.cerave.co.uk/skincare/moisturisers/moisturising-lotion-ingredients'}],unused:[],note:''};return 1`);
        await click(p, '#pr-scan', 200);
        await setFile(p, '#scan-lib', Array.from({ length: 7 }, (_, i) => PICS[i % 3]));
        await p.waitFor(`document.querySelectorAll('#scan-dyn .shot').length===7 && !document.querySelector('#scan-go').disabled`, 6000);
        const sh = await p.eval(`const s=document.querySelector('#scan-sheet .sheet');return {sw:s.scrollWidth,cw:s.clientWidth}`);
        const pr = await design(p, '#scan-sheet .sheet');
        S.ok(sh.sw <= sh.cw && !pr.smallN, '弹层里 7 张缩略图折行,没有横向滚动,触控 ≥44', { sh, small: pr.small });
        await click(p, '#scan-go', 200);
        await p.waitFor(`!!document.querySelector('#pr-label-box [data-lbl=ok]')`, 6000);
        const r = await p.eval(`return {sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth,t:document.getElementById('pr-label-box').innerText}`);
        S.ok(/cerave\.co\.uk/.test(r.t) && r.sw <= r.cw, '「顾问说」那一格的网址折行,没有横向滚动', { sw: r.sw, cw: r.cw });
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['要不要买新的 · 顾问在后台判断', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true });
        await p.eval(`(await import('/js/ui/products.js')).SHOP.delay=1500;return 1`);   // 要在产品页和详情页之间来回点,防抖放宽一点
        await tab(p, 'products', 500);
        S.ok(/还没判断/.test(await text(p, '#pr-go-shop')), '首页「要不要买」那一行:还没判断');
        await goShop(p);
        let v = await shopView(p);
        S.ok((await log(p, '/api/shop')) === 0 && v.off && v.redo === '让顾问判断', '第一次打开:不自动调,先给离线清单 +「让顾问判断」', v);
        await click(p, '#pr-shop-redo', 100);
        await p.waitFor(`!!document.getElementById('pr-shop-list')`, 4000);
        v = await shopView(p);
        const call = await p.eval(`return (__AIF.log||[]).filter(x=>x.p==='/api/shop').map(x=>({t:x.body.trigger,region:x.body.context.region,low:x.body.context.low}))`);
        S.ok(call.length === 1 && /让顾问判断/.test(call[0].t) && call[0].region === 'GB', '点了才判断一次(trigger 写明,context 带 region GB)', call);
        S.ok(JSON.stringify(v.groups) === JSON.stringify(['now:1', 'before_out:1', 'optional:1']) && /缺一支/.test(v.sum) && v.redo === '重新判断', '顾问版:一句话 + 现在就缺 / 快用完前备上 / 可买可不买', v);
        S.ok(v.links.length === 2 && v.links.every(h => /^https:\/\//.test(h)), '型号链接只认 https(没给链接的就是纯文字)', v.links);
        // 2.3.0 同类排名:新形状画成名次 1~n + 排序依据;改规则之前存下的旧形状(没 basis)只叫「型号」,不冒充排名
        const rk = await p.eval(`return [...document.querySelectorAll('#pr-shop-list .shop-it')].map(it=>({need:(it.querySelector('.shop-need')||{}).textContent||'',h:(it.querySelector('.shop-rank .sec-t')||{}).textContent||'',
            basis:(it.querySelector('.shop-basis')||{}).textContent||'',nos:[...it.querySelectorAll('.pick-no')].map(x=>x.textContent).join(),whys:it.querySelectorAll('.pick-w').length,meta:[...it.querySelectorAll('.pick-m')].map(x=>x.textContent)}))`);
        const nw = rk.find(x => /轻薄保湿/.test(x.need)), old = rk.find(x => /强清洁/.test(x.need));
        S.ok(nw && nw.h === '同类前 4 名，第 1 名最好' && /^排序依据：按成分短/.test(nw.basis) && nw.nos === '1,2,3,4' && nw.whys === 4 && nw.meta[0] === '£18 · LookFantastic', '新形状:「同类前 4 名，第 1 名最好」+ 排序依据 + 名次 1~4,每个写价格 · 在哪买、为什么排这里', nw);
        S.ok(old && old.h === '型号' && !old.basis && old.nos === '1,2', '旧形状(没 basis):标题只叫「型号」,没有排序依据', old);
        // 11/26 每一环只给 1 支:产品名当标题,紧跟价格 · 在哪买,下面「用来」「为什么是它」;不画名次、不叫「同类」
        const one = await p.eval(`const it=[...document.querySelectorAll('#pr-shop-list .shop-one')][0];return it?{h:it.querySelector('.shop-need').textContent,m:(it.querySelector('.pick-m')||{}).textContent||'',t:it.innerText,nos:it.querySelectorAll('.pick-no').length}:null`);
        S.ok(one && /^Ultra Violette Queen Screen/.test(one.h) && one.m === '£38 · Space NK' && /用来：防晒备用：白天出门前最后一步/.test(one.t) && /为什么是它：比同类几支/.test(one.t) && !one.nos && !/名/.test(one.h), '只给一支:产品名当标题 + 价格 · 在哪买 + 用来 + 为什么是它,没有名次', one);
        const meta = await text(p, '#pr-shop-meta');
        S.ok(/每样列了几个/.test(meta), '本机还存着多支排名的旧结果时,meta 照实说是改规则之前的', meta);
        S.ok(/这些不用买/.test(v.skip) && /B5 修复霜/.test(v.skip), '「这些不用买」一段', v.skip);
        const rec = await p.eval(`return {local:JSON.parse(localStorage.getItem('sk_ai_shop1')||'null'),cloud:'sk_ai_shop1' in ${DATA}}`);
        S.ok(rec.local && rec.local.uid === 'u-test' && rec.local.sig && !rec.cloud, '结果按账号存本机 sk_ai_shop1(带 uid / 签名),不进云', { uid: rec.local && rec.local.uid, cloud: rec.cloud });
        await tab(p, 'advisor', 200); await tab(p, 'products', 300);
        S.ok((await log(p, '/api/shop')) === 1 && /现在就缺 1 样/.test(await text(p, '#pr-go-shop')), '切页重画:签名没变不重调;首页那一行写「现在就缺 1 样」');
        // 本机标快用完 → 防抖后判断一次
        await itemDo(p, 'lacura', '快用完了', 100);
        await goShop(p);
        v = await shopView(p);
        S.ok(/货架变了/.test(v.st), '本机改了:先标「货架变了，结果可能过时，过几秒重判」', v.st);
        await p.waitFor(`(__AIF.log||[]).filter(x=>x.p==='/api/shop').length===2 && !document.querySelector('#pr-shop-redo[disabled]')`, 4000);
        const c2 = await p.eval(`const l=(__AIF.log||[]).filter(x=>x.p==='/api/shop').pop();return {t:l.body.trigger,low:l.body.context.low}`);
        S.ok(/Lacura.*快用完了/.test(c2.t) && c2.low.indexOf('Lacura 温和洗面奶') >= 0, '防抖后判断一次:trigger「标了「…」快用完了」,context.low 带上它', c2);
        // 连着两次本机操作只调一次;标了又撤回(签名回到上次判断)不调
        await itemDo(p, 'lacura', '还够用', 50);
        await itemDo(p, 'lacura', '快用完了', 50); await sleep(2000);
        S.ok((await log(p, '/api/shop')) === 2, '标了又撤回(签名回到上次判断时):不调');
        await itemDo(p, 'sunscreen', '快用完了', 50);
        await itemDo(p, 'wildsource', '快用完了', 50);
        await p.waitFor(`(__AIF.log||[]).filter(x=>x.p==='/api/shop').length>=3`, 4000); await sleep(700);
        const c3 = await p.eval(`return (__AIF.log||[]).filter(x=>x.p==='/api/shop').map(x=>x.body.trigger)`);
        S.ok(c3.length === 3 && /Lancaster/.test(c3[2]) && /Wild Source/.test(c3[2]), '连着两次本机操作:只调一次,两件都写进 trigger', c3);
        // 同步来的改动:不调,只标可能过时
        await p.eval(`const d=${DATA};d.sk_low1=(d.sk_low1||[]).concat(['votary']);fakeCloud.emit(d);return 1`); await sleep(1800);
        await goShop(p);
        v = await shopView(p);
        S.ok((await log(p, '/api/shop')) === 3 && /可能过时/.test(v.st) && v.groups.length === 3, '云端同步来的「快用完」:不调,留着上次结果并标「可能过时」', v.st);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['要不要买新的 · 出错 / 不用买 / 跑着 / 换账号', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true, aif: `{shopErr:'后端超时'}` });
        await tab(p, 'products', 400);
        await goShop(p);
        await click(p, '#pr-shop-redo', 100);
        await p.waitFor(`/没查成/.test((document.getElementById('pr-shop-st')||{}).textContent||'')`, 4000);
        let v = await shopView(p);
        S.ok(v.off && /后端超时/.test(v.st) && v.redo === '让顾问判断', '出错:说一句没查成,下面退回离线清单,能再点', v);
        await p.eval(`__AIF.shopErr='';__AIF.shopMs=600;__AIF.shop={verdict:'none',summary:'家里的够用。',items:[],skip:[]};return 1`);
        await click(p, '#pr-shop-redo', 150);
        v = await shopView(p);
        S.ok(/在查/.test(v.redo) && /一分钟/.test(v.st), '跑着:按钮「在查…」(禁用),状态说大约一分钟', v);
        await p.waitFor(`/现在不用买/.test((document.querySelector('.pr-shop-sum')||{}).textContent||'')`, 4000);
        v = await shopView(p);
        S.ok(/现在不用买。家里的够用/.test(v.sum) && !v.groups.length, 'verdict=none:直接说「现在不用买」+ summary', v.sum);
        // 换账号:看不到上一个人的结果(按 uid 核),不自动调
        const n = await log(p, '/api/shop');
        await p.eval(`fakeCloud.auth({uid:'u-other',email:'o@example.com',displayName:'Other',getIdToken:async()=>'t2'});return 1`); await sleep(900);
        await tab(p, 'advisor', 200); await tab(p, 'products', 400);
        await goShop(p);
        v = await shopView(p);
        S.ok(v.off && !v.groups.length && !/家里的够用/.test(v.sum) && (await log(p, '/api/shop')) === n, '换了账号:看不到上一个人的结果,退回离线,不自动调', v);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['多页 · 直达详情 / 找不到 / 返回 / 要不要买', async ({ S, open }) => {
        const p = await open({ seed: 'full', hash: '#/products/item/lacura' });
        await sleep(300);
        const h = await p.eval(`return {id:(document.getElementById('pr-item')||{dataset:{}}).dataset.id,h1:(document.querySelector('#products .pg-t')||{}).textContent,back:!!document.querySelector('#products [data-back]'),acts:[...document.querySelectorAll('#pr-item [data-iact]')].map(b=>b.textContent),sheet:!!document.getElementById('prod-sheet')}`);
        S.ok(h.id === 'lacura' && /Lacura/.test(h.h1) && h.back && !h.sheet, '直达 #/products/item/<id>:画出详情页,h1 = 产品名,有返回,不是弹层', h);
        S.ok(['快用完了', '用完了', '编辑', '不要了'].every(x => h.acts.indexOf(x) >= 0), '详情页上的动作:快用完了 / 用完了 / 编辑 / 不要了', h.acts);
        await p.eval(`document.querySelector('#products [data-back]').click();return 1`); await sleep(300);
        S.ok(await has(p, '#pr-shelf') && /#\/products$/.test(await hashOf(p)), '直达的详情页:返回 = 换成货架(没有站内来路)');
        await p.eval(`location.hash='#/products/item/nope-not-here';return 1`); await sleep(300);
        const m = await p.eval(`return {miss:!!document.getElementById('pr-item-missing'),txt:(document.getElementById('pr-item-missing')||{}).innerText||'',href:(document.getElementById('pr-item-shelf')||{getAttribute(){}}).getAttribute('href')}`);
        S.ok(m.miss && /找不到这个产品/.test(m.txt) && m.href === '#/products', 'id 不存在:一句「找不到这个产品」+ 回货架链接', m);
        await click(p, '#pr-item-shelf', 300);
        S.ok(await has(p, '#pr-shelf'), '点「回货架」回到货架');
        // 编辑仍是弹层:存完重画这一页
        await click(p, '#pr-shelf .prod[data-id=lacura]', 250);
        await itemBtn(p, '编辑'); await sleep(250);
        S.ok(await has(p, '#edit-sheet'), '编辑还是弹层(自成一体的小任务)');
        await p.eval(`document.getElementById('m-name').value='Lacura 改过名';[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(350);
        const e = await p.eval(`return {id:(document.getElementById('pr-item')||{dataset:{}}).dataset.id,h1:(document.querySelector('#products .pg-t')||{}).textContent,hash:location.hash}`);
        S.ok(e.id === 'lacura' && e.h1 === 'Lacura 改过名' && /#\/products\/item\/lacura$/.test(e.hash), '编辑存完:还在这一页,标题是新名字', e);
        // 要不要买:直达
        await p.eval(`location.hash='#/products/shop';return 1`); await sleep(300);
        const sh = await p.eval(`return {box:!!document.getElementById('pr-shop'),h1:(document.querySelector('#products .pg-t')||{}).textContent,copy:!!document.getElementById('pr-shop-copy'),back:(document.querySelector('#products [data-back]')||{}).textContent}`);
        S.ok(sh.box && sh.copy && sh.h1 === '要不要买' && /产品/.test(sh.back), '直达 #/products/shop:画出要不要买(复制清单在),h1「要不要买」,返回「产品」', sh);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['编辑 · 怎么排(❌2)', async ({ S, open }) => {
        const p = await open({ seed: 'full' });
        await tab(p, 'products', 300);
        const sched = id => p.eval(`return ((${DATA}.sk_proddefs1||[]).find(x=>x.id===${JSON.stringify(id)})||{}).schedule`);
        const openEdit = async id => { await tab(p, 'products', 150); await click(p, `#pr-shelf .prod[data-id=${id}]`, 200); await itemBtn(p, '编辑'); await sleep(250); await p.eval(`document.querySelector('#edit-sheet .pr-adv').open=true;return 1`); };
        const save = async () => { await p.eval(`[...document.querySelectorAll('#edit-sheet .sheet-actions .btn-primary')][0].click();return 1`); await sleep(350); };
        const setVal = (sel, v) => p.eval(`const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(String(v))};e.dispatchEvent(new Event('input',{bubbles:true}));return 1`);
        await openEdit('votary');
        const u = await p.eval(`const on=s=>[...document.querySelectorAll(s)].map(b=>b.dataset.v);return {types:[...document.querySelectorAll('#m-stype .chip')].map(b=>b.textContent),type:on('#m-stype [aria-checked=true]'),time:on('#m-time [aria-pressed=true]'),max:document.getElementById('m-max').value,gap:document.getElementById('m-gap').value}`);
        S.ok(JSON.stringify(u.types) === JSON.stringify(['刷酸', '维 A', '面膜', '每晚固定', '日常', '不排']) && u.type[0] === 'acid' && u.time.join() === 'pm' && u.max === '1' && u.gap === '2', '编辑里的「怎么排」四项:怎么排(六个取值)/ 早晚 / 每周最多 / 至少隔几天,显示现在存着的', u);
        await setVal('#m-max', 3); await setVal('#m-gap', 5);
        await p.eval(`document.querySelector('#m-time [data-v=am]').click();return 1`);
        await save();
        const s1 = await sched('votary');
        S.ok(s1.maxPerWeek === 3 && s1.minDaysBetween === 5 && s1.type === 'acid' && s1.time.join() === 'am,pm' && s1.enableAutoSchedule === true && s1.avoidShaveDay === true, '改每周最多 / 隔几天 / 早上也用:写进 p.schedule,其余开关不碰', s1);
        await openEdit('votary');
        const u2 = await p.eval(`return {max:document.getElementById('m-max').value,gap:document.getElementById('m-gap').value,time:[...document.querySelectorAll('#m-time [aria-pressed=true]')].map(b=>b.dataset.v).join()}`);
        S.ok(u2.max === '3' && u2.gap === '5' && u2.time === 'am,pm', '再打开:排法保持', u2);
        // 只改名字:不碰排法
        await p.eval(`document.getElementById('m-name').value='Votary 改名';return 1`); await save();
        const s2 = await sched('votary');
        S.ok(JSON.stringify(s2) === JSON.stringify(s1), '改了排法后再改名字:排法不会被重置', s2);
        // 改了类别、排法没动:照新类别重置
        await openEdit('votary');
        await p.eval(`document.querySelector('#m-role [data-v=mask]').click();return 1`);
        const u3 = await p.eval(`return {type:document.querySelector('#m-stype [aria-checked=true]').dataset.v,max:document.getElementById('m-max').value}`);
        await save();
        const s3 = await sched('votary');
        S.ok(u3.type === 'mask' && s3.type === 'mask' && s3.minDaysBetween === 6 && s3.maxPerWeek === 1, '改了类别、排法没手动动过:排法跟着新类别重置(表单里也跟着变)', { u3, s3 });
        // 改了类别、排法手动动过:保住手动改的
        await openEdit('votary');
        await setVal('#m-gap', 4);
        await p.eval(`document.querySelector('#m-role [data-v=retinol]').click();return 1`);
        await save();
        const s4 = await sched('votary');
        S.ok(s4.minDaysBetween === 4 && s4.type === 'mask' && ((await p.eval(`return (${DATA}.sk_proddefs1||[]).find(x=>x.id==='votary').role`)) === 'retinol'), '改了类别、排法手动动过:以手动改的为准,不重置', s4);
        // 换「怎么排」= 换类型:自动排的几个开关跟着类型走;journalTag 自动取名、不暴露
        await openEdit('lacura');
        S.ok(!(await has(p, '#m-jtag')), 'journalTag 不暴露');
        await p.eval(`document.querySelector('#m-stype [data-v=retinol]').click();return 1`); await save();
        const s5 = await sched('lacura');
        const jt = await p.eval(`return (${DATA}.sk_proddefs1||[]).find(x=>x.id==='lacura').journalTag`);
        S.ok(s5.type === 'retinol' && s5.enableAutoSchedule === true && !!jt, '换成「维 A」:自动排开关跟着打开,记录用的名字自动取', { s5, jt });
        // 新加的:改了排法也带进去
        await tab(p, 'products', 150);
        await click(p, '#pr-add', 200); await click(p, '#add-sheet [data-role=moist]', 200);
        await p.eval(`document.querySelector('#edit-sheet .pr-adv').open=true;document.getElementById('m-name').value='排法测试乳';return 1`);
        await setVal('#m-max', 2);
        await save();
        const sn = await p.eval(`return (${DATA}.sk_proddefs1||[]).find(x=>x.name==='排法测试乳').schedule`);
        S.ok(sn.maxPerWeek === 2 && sn.type === 'base', '新加产品:排法默认按类别,手动改了的也带进去', sn);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }],
    ['要不要买 · 排名列表:浅 / 深 × 纸墨 / 无衬线', async ({ S, open }) => {
        for (const scheme of ['light', 'dark']) for (const type of ['serif', 'sans']) {
            const p = await open({ seed: 'full', mode: 'on', login: true, scheme });
            await p.eval(`localStorage.setItem('sk_type','${type}');document.documentElement.dataset.type='${type}';return 1`);
            await tab(p, 'products', 300);
            await goShop(p);
            await click(p, '#pr-shop-redo', 100);
            await p.waitFor(`!!document.querySelector('#pr-shop-list .pick-no')`, 4000);
            const tag = scheme + '/' + type;
            const pr = await design(p, '#products');
            S.ok(!pr.emoji.length && !pr.lowCr.length && !pr.smallN && !pr.styleAttrs.length && pr.red === 0 && (scheme === 'light' || !pr.brightN) && pr.sizes.every(x => [12, 14, 16, 18, 22, 28].includes(x)), `${tag}:排名列表 0 emoji、对比度、触控 ≥44、6 档字号、不用红${scheme === 'dark' ? '、不刺眼' : ''}`, { cr: pr.lowCr, small: pr.small, sz: pr.sizes, br: pr.bright });
            const sh = await p.eval(`const r=[...document.querySelectorAll('#pr-shop-list .pick')].map(li=>getComputedStyle(li).boxShadow);return r.filter(x=>x&&x!=='none'&&!/inset/.test(x)).length`);
            S.ok(sh === 0, `${tag}:排名那几行没有投影`, sh);
            S.ok(!p.errors.length, `${tag}:0 console error`, p.errors);
            p.done(); await sleep(150);
        }
    }],
    ['深色 · 产品页(顾问版)', async ({ S, open }) => {
        const p = await open({ seed: 'full', mode: 'on', login: true, scheme: 'dark' });
        await tab(p, 'products', 400);
        const ph = await design(p, '#products');
        S.ok(!ph.emoji.length && !ph.lowCr.length && !ph.brightN && !ph.smallN && ph.red === 0 && !ph.styleAttrs.length, '深色 · 货架首页:对比度、不刺眼、触控 ≥44、不用红、没有 style=', ph);
        await goShop(p);
        await click(p, '#pr-shop-redo', 100);
        await p.waitFor(`!!document.getElementById('pr-shop-list')`, 4000);
        const pr = await design(p, '#products');
        S.ok(!pr.emoji.length && !pr.lowCr.length && !pr.brightN && !pr.smallN && pr.red === 0 && !pr.styleAttrs.length, '深色:对比度、不刺眼、触控 ≥44、不用红、没有 style=', pr);
        S.ok(!p.errors.length, '0 console error', p.errors);
    }]
]);
