import assert from 'node:assert/strict';
import { uifidOf } from '../src/posts-http.mjs';

// cookie 里有 UIFID 时能取出
assert.equal(uifidOf('a=1; UIFID=abc123; b=2'), 'abc123');
assert.equal(uifidOf('UIFID=xyz'), 'xyz');

// 没有 UIFID 时必须抛错并说明原因（作品接口签名必需）
assert.throws(() => uifidOf('sessionid=1; ttwid=2'), /UIFID/);

console.log('posts-http ok');
