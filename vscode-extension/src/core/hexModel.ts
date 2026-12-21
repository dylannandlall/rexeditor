import { PieceTable } from './pieceTable';

/**
 * One undoable change: `removed` bytes at `offset` were replaced by `inserted`.
 * Overwrite = same lengths, insert = nothing removed, delete = nothing inserted.
 */
export interface Edit {
	readonly offset: number;
	readonly removed: Uint8Array;
	readonly inserted: Uint8Array;
}

export type EditKind = 'overwrite' | 'insert' | 'delete' | 'replace';

export function editKind(edit: Edit): EditKind {
	if (edit.removed.length === 0) {
		return 'insert';
	}
	if (edit.inserted.length === 0) {
		return 'delete';
	}
	return edit.removed.length === edit.inserted.length ? 'overwrite' : 'replace';
}

export function invertEdit(edit: Edit): Edit {
	return { offset: edit.offset, removed: edit.inserted, inserted: edit.removed };
}

/** The editable byte document: a piece table plus a linear undo/redo history. */
export class HexModel {
	private readonly buffer: PieceTable;
	private undoStack: Edit[] = [];
	private redoStack: Edit[] = [];

	constructor(bytes: Uint8Array = new Uint8Array(0)) {
		this.buffer = new PieceTable(bytes);
	}

	get length(): number {
		return this.buffer.length;
	}

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	read(offset: number, length: number): Uint8Array {
		return this.buffer.read(offset, length);
	}

	get(offset: number): number | undefined {
		return this.buffer.get(offset);
	}

	getBytes(): Uint8Array {
		return this.buffer.toBytes();
	}

	/** Replaces the contents (e.g. on revert) and clears the history. */
	reset(bytes: Uint8Array): void {
		this.buffer.reset(bytes);
		this.undoStack = [];
		this.redoStack = [];
	}

	/**
	 * Overwrites bytes at `offset`. Like rexeditor, data running past the end of the file
	 * is truncated rather than growing the file. Returns undefined if nothing changed.
	 */
	overwrite(offset: number, data: Uint8Array): Edit | undefined {
		if (offset < 0 || offset >= this.length) {
			return undefined;
		}
		const bytes = data.subarray(0, Math.min(data.length, this.length - offset));
		return this.replace(offset, bytes.length, bytes);
	}

	/** Inserts bytes before `offset` (clamped to the end, so it can append). */
	insert(offset: number, data: Uint8Array): Edit | undefined {
		return this.replace(Math.max(0, Math.min(offset, this.length)), 0, data);
	}

	/** Deletes `count` bytes at `offset`. */
	delete(offset: number, count: number): Edit | undefined {
		if (offset < 0 || offset >= this.length) {
			return undefined;
		}
		return this.replace(offset, count, new Uint8Array(0));
	}

	/** General replace; records the edit for undo and clears redo. */
	replace(offset: number, deleteCount: number, data: Uint8Array): Edit | undefined {
		offset = Math.max(0, Math.min(offset, this.length));
		deleteCount = Math.max(0, Math.min(deleteCount, this.length - offset));
		const existing = this.buffer.read(offset, deleteCount);
		if (deleteCount === 0 && data.length === 0) {
			return undefined;
		}
		if (deleteCount === data.length && bytesEqual(existing, data)) {
			return undefined;
		}
		const edit: Edit = { offset, removed: existing, inserted: Uint8Array.from(data) };
		this.apply(edit);
		this.undoStack.push(edit);
		this.redoStack = [];
		return edit;
	}

	/** Undoes the latest edit; returns it (as originally applied), or undefined. */
	undo(): Edit | undefined {
		const edit = this.undoStack.pop();
		if (edit) {
			this.apply(invertEdit(edit));
			this.redoStack.push(edit);
		}
		return edit;
	}

	redo(): Edit | undefined {
		const edit = this.redoStack.pop();
		if (edit) {
			this.apply(edit);
			this.undoStack.push(edit);
		}
		return edit;
	}

	private apply(edit: Edit): void {
		if (edit.removed.length === edit.inserted.length && edit.removed.length > 0) {
			this.buffer.overwrite(edit.offset, edit.inserted);
			return;
		}
		if (edit.removed.length > 0) {
			this.buffer.delete(edit.offset, edit.removed.length);
		}
		if (edit.inserted.length > 0) {
			this.buffer.insert(edit.offset, edit.inserted);
		}
	}
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) {
		return false;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
}
