/**
 * A small subset of rexeditor's search syntax:
 *   DE AD ?? EF    hex bytes, `??` is a single-byte wildcard (spaces optional)
 *   text:hello     exact ASCII/UTF-8 text
 *   itext:hello    ASCII case-insensitive text
 * A query without a prefix is hex if it parses as hex, otherwise text.
 */
export interface SearchPattern {
	/** Byte values; ignored where `wildcard` is set. */
	bytes: Uint8Array;
	/** 1 where any byte matches. */
	wildcard: Uint8Array;
	caseInsensitive: boolean;
	description: string;
}

export interface ByteSource {
	readonly length: number;
	read(offset: number, length: number): Uint8Array;
}

export function parseQuery(query: string): SearchPattern | string {
	const trimmed = query.trim();
	if (trimmed.length === 0) {
		return 'Search query is empty';
	}
	const lower = trimmed.toLowerCase();
	if (lower.startsWith('itext:')) {
		return textPattern(query.slice(query.indexOf(':') + 1), true);
	}
	if (lower.startsWith('text:')) {
		return textPattern(query.slice(query.indexOf(':') + 1), false);
	}
	if (lower.startsWith('hex:')) {
		return parseHex(trimmed.slice(4)) ?? 'Invalid hex query: use pairs of hex digits or ??';
	}
	return parseHex(trimmed) ?? textPattern(query, false);
}

function textPattern(text: string, caseInsensitive: boolean): SearchPattern | string {
	if (text.length === 0) {
		return 'Search text is empty';
	}
	const bytes = new TextEncoder().encode(caseInsensitive ? text.toLowerCase() : text);
	return {
		bytes,
		wildcard: new Uint8Array(bytes.length),
		caseInsensitive,
		description: `${caseInsensitive ? 'itext' : 'text'} "${text}"`,
	};
}

function parseHex(input: string): SearchPattern | undefined {
	const compact = input.replace(/[\s,]+/g, '').replace(/^0x/i, '');
	if (compact.length === 0 || compact.length % 2 !== 0 || !/^([0-9a-fA-F]{2}|\?\?)+$/.test(compact)) {
		return undefined;
	}
	const n = compact.length / 2;
	const bytes = new Uint8Array(n);
	const wildcard = new Uint8Array(n);
	for (let i = 0; i < n; i++) {
		const pair = compact.slice(i * 2, i * 2 + 2);
		if (pair === '??') {
			wildcard[i] = 1;
		} else {
			bytes[i] = parseInt(pair, 16);
		}
	}
	const description = Array.from(bytes, (b, i) => (wildcard[i] ? '??' : b.toString(16).toUpperCase().padStart(2, '0'))).join(' ');
	return { bytes, wildcard, caseInsensitive: false, description };
}

function lowerAscii(b: number): number {
	return b >= 0x41 && b <= 0x5a ? b + 0x20 : b;
}

function matchesAt(hay: Uint8Array, at: number, p: SearchPattern): boolean {
	for (let j = 0; j < p.bytes.length; j++) {
		if (p.wildcard[j]) {
			continue;
		}
		const b = p.caseInsensitive ? lowerAscii(hay[at + j]) : hay[at + j];
		if (b !== p.bytes[j]) {
			return false;
		}
	}
	return true;
}

const CHUNK = 1 << 20;

/** First match starting in [from, to), scanning forward in chunks; -1 if none. */
function scanForward(src: ByteSource, p: SearchPattern, from: number, to: number): number {
	const m = p.bytes.length;
	for (let start = from; start < to; start += CHUNK) {
		const hay = src.read(start, CHUNK + m - 1);
		const last = Math.min(hay.length - m, to - 1 - start);
		for (let i = 0; i <= last; i++) {
			if (matchesAt(hay, i, p)) {
				return start + i;
			}
		}
	}
	return -1;
}

/** Last match starting in [from, to), scanning backward in chunks; -1 if none. */
function scanBackward(src: ByteSource, p: SearchPattern, from: number, to: number): number {
	const m = p.bytes.length;
	for (let end = to; end > from; end -= CHUNK) {
		const start = Math.max(from, end - CHUNK);
		const hay = src.read(start, end - start + m - 1);
		for (let i = Math.min(end - start, hay.length - m + 1) - 1; i >= 0; i--) {
			if (matchesAt(hay, i, p)) {
				return start + i;
			}
		}
	}
	return -1;
}

/**
 * Next match after (forward) or before (backward) `from`, wrapping around the file.
 * Use `inclusive` to allow a match exactly at `from` (a fresh search from the cursor).
 */
export function findNext(src: ByteSource, p: SearchPattern, from: number, forward: boolean, inclusive = false): number {
	const len = src.length;
	if (p.bytes.length === 0 || p.bytes.length > len) {
		return -1;
	}
	from = Math.max(0, Math.min(from, len));
	if (forward) {
		const start = inclusive ? from : from + 1;
		const hit = scanForward(src, p, start, len);
		return hit >= 0 ? hit : scanForward(src, p, 0, Math.min(start, len));
	}
	const end = inclusive ? from + 1 : from;
	const hit = scanBackward(src, p, 0, end);
	return hit >= 0 ? hit : scanBackward(src, p, end, len);
}

/** Parses decimal or 0x-prefixed hex offsets (underscores allowed), like rex-core. */
export function parseOffset(input: string): number | string {
	const s = input.trim().replace(/_/g, '');
	if (s.length === 0) {
		return 'Offset is empty';
	}
	if (/^0x/i.test(s)) {
		return /^0x[0-9a-f]+$/i.test(s) ? parseInt(s.slice(2), 16) : 'Invalid hexadecimal offset';
	}
	return /^\d+$/.test(s) ? parseInt(s, 10) : 'Use decimal or a 0x-prefixed hexadecimal offset';
}
