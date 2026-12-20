import assert from 'node:assert/strict';
import { parseCard, DOM_EXTRACT_CODE } from '../src/posts.mjs';

const item = parseCard('/video/7663874701685227109', '置顶\n69.8万\n\n祝陈泽生日快乐 恭喜钢牙夺冠#陈泽 #陈泽杯');
assert.equal(item.aweme_id, '7663874701685227109');
assert.equal(item.desc, '祝陈泽生日快乐 恭喜钢牙夺冠#陈泽 #陈泽杯');
assert.deepEqual(item.tags, ['陈泽', '陈泽杯']);
assert.equal(item.source, 'post');
assert.equal(item.duration, 0);

const plain = parseCard('/video/123?from=tab', '普通标题 没有tag');
assert.equal(plain.aweme_id, '123');
assert.deepEqual(plain.tags, []);

assert.ok(DOM_EXTRACT_CODE.includes('document.querySelectorAll'), '抽取代码应含 DOM 查询');
assert.ok(DOM_EXTRACT_CODE.includes('JSON.stringify'), '抽取代码应返回 JSON 字符串');

console.log('posts ok');
