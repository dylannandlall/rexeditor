import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PieceTable } from '../core/pieceTable';
import { HexModel, editKind } from '../core/hexModel';

const b = (...xs: number[]) => Uint8Array.from(xs);
const arr = (u: Uint8Array) => Array.from(u);

/** Reference implementation for randomized comparison. */
function applyRef(ref: number[], offset: number, del: number, ins: number[]): number[] {
	return [...ref.slice(0, offset), ...ins, ...ref.slice(offset + del)];
}

test('piece table: read, insert in middle/start/end, delete, overwrite', () => {
	const t = new PieceTable(b(0, 1, 2, 3, 4, 5));
	assert.equal(t.length, 6);
	assert.deepEqual(arr(t.read(2, 3)), [2, 3, 4]);
	assert.deepEqual(arr(t.read(4, 100)), [4, 5]);

	t.insert(3, b(0xaa, 0xbb));
	assert.deepEqual(arr(t.toBytes()), [0, 1, 2, 0xaa, 0xbb, 3, 4, 5]);
	t.insert(0, b(0xff));
	t.insert(t.length, b(0xee));
	assert.deepEqual(arr(t.toBytes()), [0xff, 0, 1, 2, 0xaa, 0xbb, 3, 4, 5, 0xee]);

	assert.deepEqual(arr(t.delete(3, 4)), [2, 0xaa, 0xbb, 3]);
	assert.deepEqual(arr(t.toBytes()), [0xff, 0, 1, 4, 5, 0xee]);

	assert.deepEqual(arr(t.overwrite(1, b(9, 9))), [0, 1]);
	assert.deepEqual(arr(t.toBytes()), [0xff, 9, 9, 4, 5, 0xee]);
	assert.equal(t.get(5), 0xee);
	assert.equal(t.get(6), undefined);
	assert.throws(() => t.overwrite(5, b(1, 2)), RangeError);
	assert.throws(() => t.insert(7, b(1)), RangeError);
});

test('piece table: sequential typing coalesces into one piece', () => {
	const t = new PieceTable(b(1, 2, 3, 4));
	t.insert(2, b(0x10));
	const pieces = t.pieceCount;
	t.insert(3, b(0x11));
	t.insert(4, b(0x12));
	assert.equal(t.pieceCount, pieces);
	assert.deepEqual(arr(t.toBytes()), [1, 2, 0x10, 0x11, 0x12, 3, 4]);
});

test('piece table: works on an empty buffer and grows the add buffer', () => {
	const t = new PieceTable();
	assert.equal(t.length, 0);
	assert.deepEqual(arr(t.read(0, 10)), []);
	const big = new Uint8Array(5000).map((_, i) => i & 0xff);
	t.insert(0, big);
	t.insert(2500, b(7));
	assert.equal(t.length, 5001);
	assert.equal(t.get(2500), 7);
	assert.equal(t.get(2501), 2500 & 0xff);
});

test('piece table: randomized edits match a reference array', () => {
	let seed = 12345;
	const rand = (n: number) => {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		return seed % n;
	};
	let ref = Array.from({ length: 64 }, (_, i) => i);
	const t = new PieceTable(Uint8Array.from(ref));
	for (let step = 0; step < 2000; step++) {
		const op = rand(3);
		if (op === 0) {
			const at = rand(ref.length + 1);
			const ins = Array.from({ length: 1 + rand(4) }, () => rand(256));
			t.insert(at, Uint8Array.from(ins));
			ref = applyRef(ref, at, 0, ins);
		} else if (op === 1 && ref.length > 0) {
			const at = rand(ref.length);
			const n = 1 + rand(Math.min(5, ref.length - at));
			assert.deepEqual(arr(t.delete(at, n)), ref.slice(at, at + n));
			ref = applyRef(ref, at, n, []);
		} else if (ref.length > 0) {
			const at = rand(ref.length);
			const ins = Array.from({ length: 1 + rand(Math.min(3, ref.length - at)) }, () => rand(256));
			t.overwrite(at, Uint8Array.from(ins));
			ref = applyRef(ref, at, ins.length, ins);
		}
		assert.equal(t.length, ref.length);
	}
	assert.deepEqual(arr(t.toBytes()), ref);
	const mid = Math.floor(ref.length / 3);
	assert.deepEqual(arr(t.read(mid, 17)), ref.slice(mid, mid + 17));
});

test('model: overwrite, insert, delete record edits of the right kind', () => {
	const m = new HexModel(b(0x41, 0x42, 0x43, 0x44));
	const ow = m.overwrite(1, b(0xff));
	assert.ok(ow);
	assert.equal(editKind(ow), 'overwrite');
	assert.deepEqual(arr(ow.removed), [0x42]);

	const ins = m.insert(4, b(0x01, 0x02)); // append grows the file
	assert.ok(ins);
	assert.equal(editKind(ins), 'insert');
	assert.equal(m.length, 6);

	const del = m.delete(0, 2);
	assert.ok(del);
	assert.equal(editKind(del), 'delete');
	assert.deepEqual(arr(m.getBytes()), [0x43, 0x44, 0x01, 0x02]);
});

test('model: overwrite past the end truncates instead of growing; no-ops record nothing', () => {
	const m = new HexModel(b(1, 2, 3));
	const e = m.overwrite(2, b(9, 9, 9));
	assert.ok(e);
	assert.deepEqual(arr(m.getBytes()), [1, 2, 9]);
	assert.equal(m.overwrite(3, b(1)), undefined);
	assert.equal(m.overwrite(0, b(1)), undefined, 'same byte is not an edit');
	assert.equal(m.insert(0, b()), undefined);
	assert.equal(m.delete(5, 1), undefined);
	m.undo();
	assert.deepEqual(arr(m.getBytes()), [1, 2, 3]);
	assert.equal(m.canUndo, false);
});

test('model: undo and redo restore every intermediate state', () => {
	const m = new HexModel(b(0, 1, 2, 3, 4, 5, 6, 7));
	const states = [arr(m.getBytes())];
	m.overwrite(0, b(0xaa, 0xbb));
	states.push(arr(m.getBytes()));
	m.insert(3, b(0x10, 0x11, 0x12));
	states.push(arr(m.getBytes()));
	m.delete(5, 4);
	states.push(arr(m.getBytes()));
	m.replace(1, 2, b(0x77));
	states.push(arr(m.getBytes()));

	for (let i = states.length - 2; i >= 0; i--) {
		assert.ok(m.undo());
		assert.deepEqual(arr(m.getBytes()), states[i]);
	}
	assert.equal(m.undo(), undefined);
	assert.equal(m.canRedo, true);
	for (let i = 1; i < states.length; i++) {
		assert.ok(m.redo());
		assert.deepEqual(arr(m.getBytes()), states[i]);
	}
	assert.equal(m.redo(), undefined);
});

test('model: a new edit after undo clears the redo stack', () => {
	const m = new HexModel(b(1, 2, 3));
	m.insert(0, b(9));
	m.undo();
	assert.equal(m.canRedo, true);
	m.delete(0, 1);
	assert.equal(m.canRedo, false);
	assert.deepEqual(arr(m.getBytes()), [2, 3]);
});

test('model: reset replaces contents and clears history', () => {
	const m = new HexModel(b(1, 2, 3));
	m.insert(0, b(9));
	m.reset(b(5, 6));
	assert.deepEqual(arr(m.getBytes()), [5, 6]);
	assert.equal(m.canUndo, false);
	assert.equal(m.canRedo, false);
});

test('model: editing an empty file by inserting', () => {
	const m = new HexModel();
	m.insert(0, b(0xde, 0xad));
	m.insert(2, b(0xbe, 0xef));
	assert.deepEqual(arr(m.getBytes()), [0xde, 0xad, 0xbe, 0xef]);
	m.undo();
	m.undo();
	assert.equal(m.length, 0);
});
