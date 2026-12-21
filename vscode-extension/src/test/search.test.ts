import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { findNext, parseOffset, parseQuery, SearchPattern } from '../core/search';
import { HexModel } from '../core/hexModel';

function pattern(q: string): SearchPattern {
	const p = parseQuery(q);
	assert.ok(typeof p !== 'string', `query ${q} should parse`);
	return p;
}

test('parseQuery: hex with and without spaces, wildcards, text prefixes', () => {
	assert.deepEqual(Array.from(pattern('DE AD be ef').bytes), [0xde, 0xad, 0xbe, 0xef]);
	assert.deepEqual(Array.from(pattern('deadbeef').bytes), [0xde, 0xad, 0xbe, 0xef]);
	const wild = pattern('DE ?? EF');
	assert.deepEqual(Array.from(wild.wildcard), [0, 1, 0]);
	assert.equal(wild.description, 'DE ?? EF');
	assert.deepEqual(Array.from(pattern('text:AB').bytes), [0x41, 0x42]);
	assert.equal(pattern('itext:AB').caseInsensitive, true);
	assert.equal(pattern('hello').description, 'text "hello"'); // not hex -> text
	assert.equal(typeof parseQuery('hex:XYZ'), 'string');
	assert.equal(typeof parseQuery('   '), 'string');
});

test('findNext: forward, backward and wrap-around', () => {
	//                         0     1     2     3     4     5     6     7
	const m = new HexModel(Uint8Array.from([0xde, 0xad, 0x00, 0xde, 0xad, 0x11, 0xde, 0xad]));
	const p = pattern('DE AD');
	assert.equal(findNext(m, p, 0, true, true), 0);
	assert.equal(findNext(m, p, 0, true), 3);
	assert.equal(findNext(m, p, 3, true), 6);
	assert.equal(findNext(m, p, 6, true), 0, 'wraps to the start');
	assert.equal(findNext(m, p, 6, false), 3);
	assert.equal(findNext(m, p, 0, false), 6, 'wraps to the end');
	assert.equal(findNext(m, pattern('DE ?? 11'), 0, true), 3);
	assert.equal(findNext(m, pattern('FF'), 0, true), -1);
});

test('findNext: case-insensitive text and matches across chunk boundaries', () => {
	const size = (1 << 20) + 10;
	const data = new Uint8Array(size);
	const at = (1 << 20) - 2; // straddles the 1 MiB chunk boundary
	data.set(new TextEncoder().encode('HeLLo'), at);
	const m = new HexModel(data);
	assert.equal(findNext(m, pattern('itext:hello'), 0, true, true), at);
	assert.equal(findNext(m, pattern('text:hello'), 0, true, true), -1);
	assert.equal(findNext(m, pattern('itext:hello'), size, false, false), at);
});

test('parseOffset: decimal, hex, underscores, errors', () => {
	assert.equal(parseOffset('1234'), 1234);
	assert.equal(parseOffset('0x1F'), 31);
	assert.equal(parseOffset('0X1_0'), 16);
	assert.equal(typeof parseOffset(''), 'string');
	assert.equal(typeof parseOffset('0xZZ'), 'string');
	assert.equal(typeof parseOffset('12ab'), 'string');
});
