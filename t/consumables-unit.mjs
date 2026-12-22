// 日用品 model 的不开浏览器单测(纯函数)。跑: node t/consumables-unit.mjs
import assert from 'node:assert/strict';
import { loadConsumables, consState, pickFor, DEFAULT_CONSUMABLES, CONSUMABLE_GENERIC } from '../js/model/consumables.js';

// 从没设过 → 默认只放牙膏
assert.deepEqual(loadConsumables(undefined), DEFAULT_CONSUMABLES.map(c => Object.assign({}, c)));
assert.equal(loadConsumables({}).length, 1);
assert.equal(loadConsumables({})[0].id, 'toothpaste');

// 设过(哪怕删空)就照真实的来,不再补默认
assert.deepEqual(loadConsumables({ consumables: [] }), []);
assert.deepEqual(loadConsumables({ consumables: [{ id: 'floss', name: '牙线' }] }), [{ id: 'floss', name: '牙线', note: '', gone: false, low: false }]);

// 状态
assert.equal(consState({ gone: true, low: false }), 'gone');
assert.equal(consState({ gone: false, low: true }), 'low');
assert.equal(consState({ gone: false, low: false }), 'normal');

// 推荐:牙膏给专荐(含 1450ppm 这条硬标准),未知项回退到通用原则(名字空)
const tp = pickFor('toothpaste');
assert.ok(tp.name && tp.why.indexOf('1450ppm') >= 0);
assert.equal(pickFor('floss'), CONSUMABLE_GENERIC);
assert.equal(pickFor('floss').name, '');

console.log('consumables-unit ok');