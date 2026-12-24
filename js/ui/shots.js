// ══ 一次拍很多张:选图、压缩、上限、缩略图(产品页「拍产品」和记录页「拍照分析」共用)═════════════════════
// iOS 的系统相机一次只交回一张(<input capture>),所以界面是「再拍一张」一张张接着拍 + 从相册一次多选;拍好的摆成缩略图,每张能单独删。
// 【要紧 · 上限要和后端一起改】一次 MAX_SHOTS 张(server.py LIM['photos'])、单张 dataURL ≤ MAX_CHARS 个字符:
//   10 张 + 上次的正脸 1 张 ≈ 11 MB,加上快照装得进后端的请求体上限 16 MB(MAXBODY)。平常一张 20 到 40 万字符。
// 【要紧】超出上限、读不出来的都要说出来(addedText),不悄悄丢。
import { esc, ico } from './sheets.js';

export const MAX_SHOTS = 10;
export const MAX_SIDE = 1280;
export const MAX_CHARS = 1000000;

// 压到长边 max 的 JPEG;还超过 MAX_CHARS 就一档档降质量。画布给不出图(内存不够)→ null
export function toJpeg(src, w, h, max) {
    const k = Math.min(1, (max || MAX_SIDE) / Math.max(w, h, 1));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    let url = '';
    for (const q of [0.85, 0.7, 0.55, 0.4]) { url = c.toDataURL('image/jpeg', q); if (url.length <= MAX_CHARS) break; }
    return /^data:image\/jpeg;base64,./.test(url) ? url : null;
}
// 一个文件 → dataURL;读不出来 → null
export function readImage(file, max) {
    return new Promise(res => {
        if (!file) return res(null);
        const url = URL.createObjectURL(file), img = new Image();
        const end = v => { URL.revokeObjectURL(url); res(v); };
        img.onload = () => { try { end(toJpeg(img, img.naturalWidth || img.width, img.naturalHeight || img.height, max)); } catch (e) { end(null); } };
        img.onerror = () => end(null);
        img.src = url;
    });
}
// 一批文件,最多还能收 room 张 → {urls, bad(读不出来几张), over(超出上限没收几张)}。一张张解码:手机上十张原图同时解码会把页面撑爆
export async function readShots(files, room) {
    const list = Array.from(files || []), take = list.slice(0, Math.max(0, room)), urls = [];
    for (const f of take) { const u = await readImage(f); if (u) urls.push(u); }
    return { urls, bad: take.length - urls.length, over: list.length - take.length };
}
export function addedText(r) {
    return [r.over ? '一次最多 ' + MAX_SHOTS + ' 张，多出来的 ' + r.over + ' 张没加进来。' : '', r.bad ? '有 ' + r.bad + ' 张读不出来，没加进来。' : ''].join('');
}
// 选文件的框:处理函数直接挂在 input 上(不靠冒泡)—— 系统相机开着的时候这一屏可能重画,input 已经不在页面上了,选回来的照片照样要收
export function onFiles(input, fn) {
    if (!input) return;
    input.addEventListener('change', () => { const files = Array.from(input.files || []); input.value = ''; if (files.length) fn(files); });
}
let _id = 0;
export function newShot(url, view) { return { id: ++_id, url, view: view || '' }; }
// 缩略图一排四张,下面标第几张(顾问说「第 3 张太糊」时对得上)。o = {name(shot) 角度这类小字, sel(正在看的 id), pick(能点开看), del:false(只看,不能删,也不标号)}
export function shotsHtml(shots, o) {
    o = o || {};
    return `<ul class="shots${o.del === false ? ' ro' : ''}">${shots.map((x, i) => {
        const nm = o.name ? o.name(x) : '', alt = '第 ' + (i + 1) + ' 张' + (nm ? '，' + nm : '');
        const img = `<img src="${x.url}" alt="${esc(alt)}">`;
        return `<li class="shot${o.sel === x.id ? ' cur' : ''}">${o.pick ? `<button type="button" class="shot-b" data-shot="${x.id}" aria-pressed="${o.sel === x.id}" aria-label="看${esc(alt)}">${img}</button>` : `<span class="shot-b">${img}</span>`}
            ${o.del === false ? '' : `<button type="button" class="shot-x" data-shot-x="${x.id}" aria-label="删掉${esc(alt)}"><span>${ico('x', 'sm')}</span></button><span class="meta">${i + 1}${nm ? ' ' + esc(nm) : ''}</span>`}</li>`;
    }).join('')}</ul>`;
}
