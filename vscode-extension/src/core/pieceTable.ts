/**
 * A piece table over bytes, the same idea rex-core's buffer uses: the original file
 * contents are never copied or shifted. Edits append new bytes to an "add" buffer and
 * rearrange a list of pieces that point into either buffer, so inserting or deleting in
 * a large file costs O(pieces), not O(file size).
 */

const enum Source {
	Original = 0,
	Add = 1,
}

interface Piece {
	src: Source;
	start: number;
	length: number;
}

export class PieceTable {
	private original: Uint8Array;
	private add: Uint8Array = new Uint8Array(1024);
	private addLength = 0;
	private pieces: Piece[] = [];
	private total = 0;

	constructor(original: Uint8Array = new Uint8Array(0)) {
		this.original = original;
		this.reset(original);
	}

	/** Replaces the whole contents, dropping all pieces and the add buffer. */
	reset(original: Uint8Array): void {
		this.original = original;
		this.add = new Uint8Array(1024);
		this.addLength = 0;
		this.pieces = original.length > 0 ? [{ src: Source.Original, start: 0, length: original.length }] : [];
		this.total = original.length;
	}

	get length(): number {
		return this.total;
	}

	/** Number of pieces (exposed for tests and diagnostics). */
	get pieceCount(): number {
		return this.pieces.length;
	}

	/** Reads up to `length` bytes starting at `offset`; the result is shorter near the end. */
	read(offset: number, length: number): Uint8Array {
		offset = Math.max(0, Math.min(offset, this.total));
		length = Math.max(0, Math.min(length, this.total - offset));
		const out = new Uint8Array(length);
		if (length === 0) {
			return out;
		}
		let [index, inner] = this.locate(offset);
		let written = 0;
		while (written < length && index < this.pieces.length) {
			const piece = this.pieces[index];
			const take = Math.min(piece.length - inner, length - written);
			const buf = piece.src === Source.Original ? this.original : this.add;
			out.set(buf.subarray(piece.start + inner, piece.start + inner + take), written);
			written += take;
			index++;
			inner = 0;
		}
		return out;
	}

	/** Returns the byte at `offset`, or undefined past the end. */
	get(offset: number): number | undefined {
		if (offset < 0 || offset >= this.total) {
			return undefined;
		}
		const [index, inner] = this.locate(offset);
		const piece = this.pieces[index];
		return (piece.src === Source.Original ? this.original : this.add)[piece.start + inner];
	}

	toBytes(): Uint8Array {
		return this.read(0, this.total);
	}

	/** Inserts `data` before `offset` (offset may equal length to append). */
	insert(offset: number, data: Uint8Array): void {
		if (offset < 0 || offset > this.total) {
			throw new RangeError(`insert offset ${offset} out of range 0..${this.total}`);
		}
		if (data.length === 0) {
			return;
		}
		const addStart = this.appendToAdd(data);
		const piece: Piece = { src: Source.Add, start: addStart, length: data.length };
		this.total += data.length;

		if (offset === this.total - data.length) {
			// Appending at the end: extend the last piece when it is contiguous in the add buffer.
			const last = this.pieces[this.pieces.length - 1];
			if (last && last.src === Source.Add && last.start + last.length === addStart) {
				last.length += data.length;
			} else {
				this.pieces.push(piece);
			}
			return;
		}

		const [index, inner] = this.locate(offset);
		if (inner === 0) {
			const prev = this.pieces[index - 1];
			if (prev && prev.src === Source.Add && prev.start + prev.length === addStart) {
				// Typing sequentially in Insert mode keeps growing one piece.
				prev.length += data.length;
			} else {
				this.pieces.splice(index, 0, piece);
			}
			return;
		}
		const target = this.pieces[index];
		const left: Piece = { src: target.src, start: target.start, length: inner };
		const right: Piece = { src: target.src, start: target.start + inner, length: target.length - inner };
		this.pieces.splice(index, 1, left, piece, right);
	}

	/** Deletes `count` bytes at `offset` and returns them. */
	delete(offset: number, count: number): Uint8Array {
		if (offset < 0 || offset > this.total) {
			throw new RangeError(`delete offset ${offset} out of range 0..${this.total}`);
		}
		count = Math.max(0, Math.min(count, this.total - offset));
		const removed = this.read(offset, count);
		if (count === 0) {
			return removed;
		}
		let [index, inner] = this.locate(offset);
		const replacement: Piece[] = [];
		const first = this.pieces[index];
		if (inner > 0) {
			replacement.push({ src: first.src, start: first.start, length: inner });
		}
		let remaining = count;
		let end = index;
		while (remaining > 0) {
			const piece = this.pieces[end];
			const avail = piece.length - inner;
			if (remaining < avail) {
				replacement.push({ src: piece.src, start: piece.start + inner + remaining, length: avail - remaining });
				remaining = 0;
			} else {
				remaining -= avail;
			}
			end++;
			inner = 0;
		}
		this.pieces.splice(index, end - index, ...replacement);
		this.total -= count;
		return removed;
	}

	/** Overwrites bytes in place (no size change); the range must lie within the buffer. */
	overwrite(offset: number, data: Uint8Array): Uint8Array {
		if (offset < 0 || offset + data.length > this.total) {
			throw new RangeError(`overwrite ${offset}+${data.length} out of range 0..${this.total}`);
		}
		const before = this.delete(offset, data.length);
		this.insert(offset, data);
		return before;
	}

	/** Finds the piece containing `offset`: [piece index, offset within the piece]. */
	private locate(offset: number): [number, number] {
		let pos = 0;
		for (let i = 0; i < this.pieces.length; i++) {
			const len = this.pieces[i].length;
			if (offset < pos + len) {
				return [i, offset - pos];
			}
			pos += len;
		}
		return [this.pieces.length, 0];
	}

	private appendToAdd(data: Uint8Array): number {
		const needed = this.addLength + data.length;
		if (needed > this.add.length) {
			let size = this.add.length * 2;
			while (size < needed) {
				size *= 2;
			}
			const grown = new Uint8Array(size);
			grown.set(this.add.subarray(0, this.addLength));
			this.add = grown;
		}
		const start = this.addLength;
		this.add.set(data, start);
		this.addLength = needed;
		return start;
	}
}
