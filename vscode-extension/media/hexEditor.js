// @ts-check
// Webview side of the rexeditor hex editor. The extension host owns the bytes; this
// script only ever holds a small window around the visible rows and asks the host for
// more as you scroll, so the DOM stays the size of the screen whatever the file size.
(function () {
	// @ts-ignore acquireVsCodeApi is injected by VS Code.
	const vscode = acquireVsCodeApi();

	/** Scroll height cap: browsers can't size elements beyond ~33M px, so scale past this. */
	const MAX_SCROLL_PX = 8_000_000;
	const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0'));

	const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
	const scroller = $('scroller');
	const rowsEl = $('rows');
	const spacer = $('spacer');
	const header = $('header');
	const inspector = $('inspector');
	const promptEl = $('prompt');
	const promptLabel = $('prompt-label');
	const promptInput = /** @type {HTMLInputElement} */ ($('prompt-input'));
	const statusMode = $('status-mode');
	const statusPos = $('status-pos');
	const statusMsg = $('status-msg');
	const helpEl = $('help');

	const saved = vscode.getState() || {};
	const st = {
		ready: false,
		len: 0,
		fileName: '',
		configBpr: 16,
		bpr: saved.bpr || 16,
		bprOverride: !!saved.bprOverride,
		coloring: 'plain',
		cursor: saved.cursor || 0,
		anchor: saved.anchor || 0,
		column: saved.column === 'ascii' ? 'ascii' : 'hex',
		/** 'view' | 'overwrite' | 'insert', like rexeditor's View/Overwrite/Insert modes. */
		mode: 'view',
		endian: saved.endian === 'be' ? 'be' : 'le',
		visual: false,
		showInspector: saved.showInspector !== false,
		firstRow: saved.firstRow || 0,
		rowH: 20,
		message: 'Press ? for keys, i to edit',
	};

	/** First nibble typed but not yet committed: { offset, value (high nibble << 4), insert }. */
	let pending = /** @type {{offset:number, value:number, insert:boolean} | null} */ (null);
	/** The byte window around the visible rows. */
	let win = { offset: 0, bytes: new Uint8Array(0), valid: false };
	let latestReq = 0;
	let match = /** @type {{offset:number, length:number} | null} */ (null);
	let lastQuery = saved.lastQuery || '';
	/** 'goto' | 'find' while the prompt is open. */
	let promptKind = '';
	let dragging = false;

	// ------------------------------------------------------------------ geometry

	function viewLen() {
		return st.len + (pending && pending.insert ? 1 : 0);
	}
	function maxCursor() {
		return st.mode === 'insert' ? st.len : Math.max(0, st.len - 1);
	}
	function totalRows() {
		const slots = viewLen() + (st.mode === 'insert' ? 1 : 0);
		return Math.max(1, Math.ceil(slots / st.bpr));
	}
	function visibleRows() {
		return Math.max(1, Math.floor(scroller.clientHeight / st.rowH));
	}
	function maxFirst() {
		return Math.max(0, totalRows() - visibleRows());
	}
	function scrollSpan() {
		return Math.min(maxFirst() * st.rowH, MAX_SCROLL_PX);
	}
	function selLo() {
		return Math.min(st.anchor, st.cursor);
	}
	function selHi() {
		return Math.max(st.anchor, st.cursor);
	}

	function layout() {
		measureRow();
		rowsEl.style.height = scroller.clientHeight + 'px';
		spacer.style.height = scrollSpan() + 'px';
		st.firstRow = Math.min(st.firstRow, maxFirst());
		syncScrollTop();
	}

	function syncScrollTop() {
		const mf = maxFirst();
		const top = mf === 0 ? 0 : (st.firstRow / mf) * scrollSpan();
		// The scroll handler maps scrollTop back to the same row, so no feedback loop.
		if (Math.abs(scroller.scrollTop - top) > 0.5) {
			scroller.scrollTop = top;
		}
	}

	function ensureVisible(offset) {
		const row = Math.floor(offset / st.bpr);
		const vis = visibleRows();
		if (row < st.firstRow) {
			st.firstRow = row;
		} else if (row >= st.firstRow + vis) {
			st.firstRow = row - vis + 1;
		}
		st.firstRow = Math.max(0, Math.min(st.firstRow, maxFirst()));
		syncScrollTop();
	}

	// ------------------------------------------------------------------ data window

	function rawByte(o) {
		const i = o - win.offset;
		return i >= 0 && i < win.bytes.length ? win.bytes[i] : undefined;
	}

	/** Byte as displayed, including an uncommitted nibble. */
	function byteAt(o) {
		if (pending && pending.insert) {
			if (o === pending.offset) {
				return pending.value;
			}
			if (o > pending.offset) {
				o--;
			}
		}
		const b = rawByte(o);
		if (pending && !pending.insert && o === pending.offset && b !== undefined) {
			return pending.value | (b & 0x0f);
		}
		return b;
	}

	function ensureData(force) {
		if (!st.ready) {
			return;
		}
		const vis = visibleRows();
		const start = st.firstRow * st.bpr;
		const end = Math.min(st.len, (st.firstRow + vis + 1) * st.bpr);
		const needFrom = Math.max(0, start - 1);
		const covered = win.valid && needFrom >= win.offset && end <= win.offset + win.bytes.length;
		if (covered && !force) {
			return;
		}
		const margin = vis * st.bpr * 2;
		const from = Math.max(0, needFrom - margin);
		const length = Math.min(st.len, end + margin + 8) - from;
		latestReq++;
		vscode.postMessage({ type: 'read', reqId: latestReq, offset: from, length: Math.max(0, length) });
	}

	/** Applies our own edit to the local window right away, so fast typing stays consistent. */
	function sendEdit(offset, deleteCount, data) {
		vscode.postMessage({ type: 'edit', offset, deleteCount, data });
		const i = offset - win.offset;
		if (win.valid && i >= 0 && i <= win.bytes.length) {
			const before = win.bytes.subarray(0, i);
			const after = win.bytes.subarray(Math.min(win.bytes.length, i + deleteCount));
			const next = new Uint8Array(before.length + data.length + after.length);
			next.set(before, 0);
			next.set(data, before.length);
			next.set(after, before.length + data.length);
			win.bytes = next;
		} else {
			win.valid = false;
		}
		st.len += data.length - deleteCount;
		match = null;
		latestReq++; // Any in-flight read predates this edit; ignore it.
	}

	// ------------------------------------------------------------------ editing

	function commitPending() {
		if (!pending) {
			return;
		}
		const p = pending;
		pending = null;
		if (p.insert) {
			sendEdit(p.offset, 0, [p.value]);
		} else {
			const orig = rawByte(p.offset);
			sendEdit(p.offset, 1, [p.value | ((orig ?? 0) & 0x0f)]);
		}
	}

	function setCursor(offset, extend) {
		st.cursor = Math.max(0, Math.min(offset, maxCursor()));
		if (!extend) {
			st.anchor = st.cursor;
		}
		ensureVisible(st.cursor);
	}

	function move(delta, extend) {
		commitPending();
		setCursor(st.cursor + delta, extend);
	}

	function setMode(mode) {
		commitPending();
		st.mode = mode;
		st.cursor = Math.min(st.cursor, maxCursor());
		st.anchor = Math.min(st.anchor, maxCursor());
		st.message =
			mode === 'view'
				? 'View mode'
				: mode === 'overwrite'
					? 'Overwrite mode: type hex digits (or text in the ASCII column); i switches to Insert, Esc returns to View'
					: 'Insert mode: typed bytes are inserted before the cursor; i switches to Overwrite, Esc returns to View';
	}

	function typeNibble(n) {
		if (!pending) {
			st.anchor = st.cursor;
			if (st.mode === 'overwrite') {
				if (st.cursor >= st.len) {
					st.message = 'End of file: press i for Insert mode to append bytes';
					return;
				}
				pending = { offset: st.cursor, value: n << 4, insert: false };
			} else {
				pending = { offset: st.cursor, value: n << 4, insert: true };
			}
			return;
		}
		const p = pending;
		pending = null;
		sendEdit(p.offset, p.insert ? 0 : 1, [p.value | n]);
		setCursor(p.offset + 1, false);
	}

	function typeAscii(code) {
		commitPending();
		if (st.mode === 'overwrite') {
			if (st.cursor >= st.len) {
				st.message = 'End of file: press i for Insert mode to append bytes';
				return;
			}
			sendEdit(st.cursor, 1, [code]);
		} else {
			sendEdit(st.cursor, 0, [code]);
		}
		setCursor(st.cursor + 1, false);
	}

	function writeBytes(bytes) {
		commitPending();
		if (bytes.length === 0) {
			return;
		}
		if (st.mode === 'overwrite') {
			const n = Math.min(bytes.length, st.len - st.cursor);
			if (n <= 0) {
				st.message = 'End of file: press i for Insert mode to append bytes';
				return;
			}
			sendEdit(st.cursor, n, bytes.slice(0, n));
			st.message = `Overwrote ${n} byte(s)` + (n < bytes.length ? ' (truncated at end of file)' : '');
			setCursor(st.cursor + n, false);
		} else {
			sendEdit(st.cursor, 0, bytes);
			st.message = `Inserted ${bytes.length} byte(s)`;
			setCursor(st.cursor + bytes.length, false);
		}
	}

	function deleteSelection() {
		commitPending();
		if (st.len === 0) {
			return;
		}
		const lo = Math.min(selLo(), st.len - 1);
		const hi = Math.min(selHi(), st.len - 1);
		if (st.cursor >= st.len && st.anchor >= st.len) {
			st.message = 'Nothing to delete at the end-of-file position';
			return;
		}
		sendEdit(lo, hi - lo + 1, []);
		st.message = `Deleted ${hi - lo + 1} byte(s)`;
		setCursor(lo, false);
	}

	// ------------------------------------------------------------------ commands

	function copy(format) {
		commitPending();
		if (st.len === 0) {
			return;
		}
		const lo = Math.min(selLo(), st.len - 1);
		const hi = Math.min(selHi(), st.len - 1);
		vscode.postMessage({ type: 'copy', offset: lo, length: hi - lo + 1, format });
	}

	function search(forward, inclusive) {
		commitPending();
		if (!lastQuery) {
			openPrompt('find');
			return;
		}
		vscode.postMessage({ type: 'search', query: lastQuery, from: st.cursor, forward, inclusive });
	}

	function goTo(text) {
		const s = text.trim().replace(/_/g, '');
		let offset;
		if (/^0x[0-9a-f]+$/i.test(s)) {
			offset = parseInt(s.slice(2), 16);
		} else if (/^\d+$/.test(s)) {
			offset = parseInt(s, 10);
		} else {
			st.message = 'Use decimal or a 0x-prefixed hexadecimal offset';
			return;
		}
		commitPending();
		if (offset > maxCursor()) {
			st.message = `Offset 0x${offset.toString(16).toUpperCase()} is past the end; moved to the last byte`;
		} else {
			st.message = `Jumped to 0x${offset.toString(16).toUpperCase()}`;
		}
		setCursor(offset, false);
	}

	function changeBpr(next) {
		commitPending();
		st.bpr = Math.max(1, Math.min(64, next));
		st.bprOverride = st.bpr !== st.configBpr;
		st.message = `Bytes per row: ${st.bpr}`;
		layout();
		ensureVisible(st.cursor);
	}

	function openPrompt(kind) {
		commitPending();
		promptKind = kind;
		promptLabel.textContent = kind === 'goto' ? 'Go to offset (dec or 0x hex):' : 'Search (DE AD ?? EF, text:, itext:):';
		promptInput.value = kind === 'find' ? lastQuery : '';
		promptEl.hidden = false;
		promptInput.focus();
		promptInput.select();
		render();
	}

	function closePrompt() {
		promptEl.hidden = true;
		promptKind = '';
		scroller.focus();
		render();
	}

	// ------------------------------------------------------------------ input

	window.addEventListener('keydown', (e) => {
		if (!st.ready || e.target === promptInput) {
			return;
		}
		if (!helpEl.hidden) {
			if (e.key === 'Escape' || e.key === '?' || e.key === 'q' || e.key === 'F1') {
				helpEl.hidden = true;
			}
			e.preventDefault();
			return;
		}
		const ctrl = e.ctrlKey || e.metaKey;
		// Leave chords (Ctrl+S, Ctrl+Z, Ctrl+C ...) to VS Code, except Ctrl+Home/End.
		if (e.altKey || (ctrl && e.key !== 'Home' && e.key !== 'End')) {
			return;
		}
		if (handleKey(e, ctrl)) {
			e.preventDefault();
			render();
			ensureData(false);
		}
	});

	function handleKey(e, ctrl) {
		const extend = e.shiftKey || st.visual;
		const page = visibleRows() * st.bpr;
		const editing = st.mode !== 'view';
		switch (e.key) {
			case 'ArrowLeft': move(-1, extend); return true;
			case 'ArrowRight': move(1, extend); return true;
			case 'ArrowUp': move(-st.bpr, extend); return true;
			case 'ArrowDown': move(st.bpr, extend); return true;
			case 'PageUp': move(-page, extend); return true;
			case 'PageDown': move(page, extend); return true;
			case 'Home':
				commitPending();
				setCursor(ctrl ? 0 : st.cursor - (st.cursor % st.bpr), extend);
				return true;
			case 'End':
				commitPending();
				setCursor(ctrl ? st.len : st.cursor - (st.cursor % st.bpr) + st.bpr - 1, extend);
				return true;
			case 'Tab':
				commitPending();
				st.column = st.column === 'hex' ? 'ascii' : 'hex';
				return true;
			case 'Insert':
				setMode(st.mode === 'view' ? 'insert' : st.mode === 'insert' ? 'overwrite' : 'insert');
				return true;
			case 'Escape':
				if (pending) {
					pending = null; // Discard a half-typed byte.
				} else if (editing) {
					setMode('view');
				} else if (st.visual) {
					st.visual = false;
					st.message = 'Visual selection off';
				} else {
					st.anchor = st.cursor;
					match = null;
				}
				return true;
			case 'F1':
				helpEl.hidden = false;
				return true;
			case 'F3':
				search(!e.shiftKey, false);
				return true;
			case 'Backspace':
			case 'Delete':
				if (editing) {
					deleteSelection();
					return true;
				}
				return false;
		}
		if (e.key.length !== 1) {
			return false;
		}
		const ch = e.key;
		if (editing) {
			if (st.column === 'hex') {
				if (/^[0-9a-fA-F]$/.test(ch)) {
					typeNibble(parseInt(ch, 16));
				} else if (ch === 'i') {
					setMode(st.mode === 'overwrite' ? 'insert' : 'overwrite');
				}
			} else {
				const code = ch.charCodeAt(0);
				if (code >= 0x20 && code < 0x7f) {
					typeAscii(code);
				}
			}
			return true;
		}
		return viewChar(ch);
	}

	/** Single-key commands in View mode, matching the rexeditor TUI. */
	function viewChar(ch) {
		const v = st.visual;
		switch (ch) {
			case 'h': move(-1, v); return true;
			case 'l': move(1, v); return true;
			case 'k': move(-st.bpr, v); return true;
			case 'j': move(st.bpr, v); return true;
			case 'g': setCursor(0, v); return true;
			case 'G': setCursor(st.len, v); return true;
			case 'i': setMode('overwrite'); return true;
			case 'n': search(true, false); return true;
			case 'N': search(false, false); return true;
			case 'u': vscode.postMessage({ type: 'undo' }); return true;
			case 'y': copy('hex'); return true;
			case 'Y': copy('spaced'); return true;
			case 'A': copy('ascii'); return true;
			case '/': openPrompt('find'); return true;
			case ':': openPrompt('goto'); return true;
			case 'S': vscode.postMessage({ type: 'saveAs' }); return true;
			case 'e':
				st.endian = st.endian === 'le' ? 'be' : 'le';
				st.message = st.endian === 'le' ? 'Inspector: little-endian' : 'Inspector: big-endian';
				return true;
			case 'p': st.showInspector = !st.showInspector; return true;
			case 'v':
				st.visual = !st.visual;
				st.message = st.visual ? 'Visual selection on: movement extends the selection (v or Esc to stop)' : 'Visual selection off';
				return true;
			case '+':
			case '=': changeBpr(st.bpr + 1); return true;
			case '-': changeBpr(st.bpr - 1); return true;
			case '0': changeBpr(st.configBpr); return true;
			case '?': helpEl.hidden = false; return true;
		}
		return false;
	}

	promptInput.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			closePrompt();
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const value = promptInput.value;
			const kind = promptKind;
			closePrompt();
			if (kind === 'goto') {
				goTo(value);
			} else if (value.trim()) {
				lastQuery = value;
				search(true, true);
			}
			render();
			ensureData(false);
		}
	});

	scroller.addEventListener('scroll', () => {
		const span = scrollSpan();
		st.firstRow = span === 0 ? 0 : Math.round((scroller.scrollTop / span) * maxFirst());
		render();
		ensureData(false);
	});

	function offsetFromEvent(e) {
		const t = /** @type {HTMLElement | null} */ (e.target instanceof HTMLElement ? e.target.closest('[data-o]') : null);
		return t ? { offset: Number(t.dataset.o), column: t.dataset.c === 'a' ? 'ascii' : 'hex' } : undefined;
	}

	rowsEl.addEventListener('mousedown', (e) => {
		const hit = offsetFromEvent(e);
		if (!hit || e.button !== 0) {
			return;
		}
		e.preventDefault();
		commitPending();
		st.column = hit.column;
		setCursor(hit.offset, e.shiftKey);
		dragging = true;
		scroller.focus();
		render();
		ensureData(false);
	});
	rowsEl.addEventListener('mousemove', (e) => {
		if (!dragging) {
			return;
		}
		const hit = offsetFromEvent(e);
		if (hit && hit.offset !== st.cursor) {
			setCursor(hit.offset, true);
			render();
		}
	});
	window.addEventListener('mouseup', () => (dragging = false));

	document.addEventListener('copy', (e) => {
		if (e.target === promptInput) {
			return;
		}
		e.preventDefault();
		copy(st.column === 'ascii' ? 'ascii' : 'hex');
	});

	document.addEventListener('paste', (e) => {
		if (e.target === promptInput || !e.clipboardData) {
			return;
		}
		e.preventDefault();
		const text = e.clipboardData.getData('text/plain');
		if (st.mode === 'view') {
			st.message = 'Press i to enter Overwrite or Insert mode before pasting';
		} else if (st.column === 'hex') {
			const compact = text.replace(/0x/gi, '').replace(/[\s,]+/g, '');
			if (!/^([0-9a-fA-F]{2})*$/.test(compact)) {
				st.message = 'Clipboard is not hex bytes (paste in the ASCII column to insert text)';
			} else {
				writeBytes(Array.from({ length: compact.length / 2 }, (_, i) => parseInt(compact.slice(i * 2, i * 2 + 2), 16)));
			}
		} else {
			writeBytes(Array.from(new TextEncoder().encode(text)));
		}
		render();
		ensureData(false);
	});

	new ResizeObserver(() => {
		if (st.ready) {
			layout();
			render();
			ensureData(false);
		}
	}).observe(scroller);

	// ------------------------------------------------------------------ host messages

	window.addEventListener('message', (event) => {
		const msg = event.data;
		switch (msg.type) {
			case 'init':
				st.ready = true;
				st.len = msg.length;
				st.fileName = msg.fileName;
				applyConfig(msg);
				st.cursor = Math.min(st.cursor, maxCursor());
				st.anchor = Math.min(st.anchor, maxCursor());
				layout();
				render();
				ensureData(true);
				scroller.focus();
				break;
			case 'config':
				applyConfig(msg);
				layout();
				render();
				ensureData(true);
				break;
			case 'data':
				if (msg.reqId !== latestReq) {
					return;
				}
				win = { offset: msg.offset, bytes: Uint8Array.from(msg.bytes), valid: true };
				st.len = msg.length;
				render();
				break;
			case 'changed':
				st.len = msg.length;
				if (msg.reveal !== undefined) {
					pending = null;
					match = null;
					setCursor(msg.reveal, false);
				}
				st.cursor = Math.min(st.cursor, maxCursor());
				st.anchor = Math.min(st.anchor, maxCursor());
				layout();
				ensureData(true);
				break;
			case 'searchResult':
				st.message = msg.message;
				if (msg.offset >= 0) {
					match = { offset: msg.offset, length: msg.length };
					setCursor(msg.offset, false);
				}
				render();
				ensureData(false);
				break;
			case 'status':
				st.message = msg.message;
				render();
				break;
			case 'command':
				if (st.ready && promptEl.hidden) {
					openPrompt(msg.command === 'goto' ? 'goto' : 'find');
				}
				break;
		}
	});

	function applyConfig(msg) {
		st.configBpr = msg.bytesPerRow;
		st.coloring = msg.byteColoring;
		if (!st.bprOverride) {
			st.bpr = msg.bytesPerRow;
		}
	}

	// ------------------------------------------------------------------ rendering

	function esc(ch) {
		return ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch;
	}

	function classFor(b) {
		if (st.coloring !== 'byteClass') {
			return '';
		}
		if (b === 0) {
			return ' z';
		}
		if (b >= 0x20 && b < 0x7f) {
			return ' p';
		}
		return b < 0x20 || b === 0x7f ? ' c' : '';
	}

	function render() {
		measureRow();
		const vis = visibleRows();
		const vlen = viewLen();
		const width = Math.max(8, (Math.max(vlen, 1) - 1).toString(16).length);
		const lo = selLo();
		const hi = selHi();
		const hasSel = hi > lo;
		const matchEnd = match ? match.offset + match.length : -1;
		const hexCol = st.column === 'hex';

		let html = '';
		for (let r = 0; r < vis; r++) {
			const row = st.firstRow + r;
			const start = row * st.bpr;
			if (row >= totalRows()) {
				html += '<div class="row"></div>';
				continue;
			}
			let hex = '';
			let asc = '';
			for (let i = 0; i < st.bpr; i++) {
				const o = start + i;
				const gap = i % 8 === 7 && i !== st.bpr - 1 ? ' gap' : '';
				let cls = '';
				if (o === st.cursor) {
					cls += ' CUR';
				} else if (hasSel && o >= lo && o <= hi) {
					cls += ' sel';
				}
				if (match && o >= match.offset && o < matchEnd) {
					cls += ' match';
				}
				if (o < vlen) {
					const b = byteAt(o);
					if (pending && o === pending.offset) {
						cls += ' pending';
					}
					if (b === undefined) {
						hex += `<span class="b missing${gap}${cls.replace(' CUR', hexCol ? ' cur' : ' cur2')}" data-o="${o}">··</span>`;
						asc += `<span class="missing${cls.replace(' CUR', hexCol ? ' cur2' : ' cur')}" data-o="${o}" data-c="a"> </span>`;
						continue;
					}
					const text = pending && o === pending.offset ? HEX[b][0] + (pending.insert ? '_' : HEX[b][1]) : HEX[b];
					hex += `<span class="b${classFor(b)}${gap}${cls.replace(' CUR', hexCol ? ' cur' : ' cur2')}" data-o="${o}">${text}</span>`;
					const ch = b >= 0x20 && b < 0x7f ? esc(String.fromCharCode(b)) : '.';
					asc += `<span class="${(classFor(b) + cls.replace(' CUR', hexCol ? ' cur2' : ' cur')).trim()}" data-o="${o}" data-c="a">${ch}</span>`;
				} else if (o === vlen && st.mode === 'insert') {
					// The end-of-file slot where Insert mode appends.
					hex += `<span class="b empty${gap}${cls.replace(' CUR', hexCol ? ' cur' : ' cur2')}" data-o="${o}">__</span>`;
					asc += `<span class="empty${cls.replace(' CUR', hexCol ? ' cur2' : ' cur')}" data-o="${o}" data-c="a"> </span>`;
				} else {
					hex += `<span class="b${gap}">  </span>`;
					asc += ' ';
				}
			}
			const off = start.toString(16).toUpperCase().padStart(width, '0');
			html += `<div class="row"><span class="off">${off}</span><span class="hex">${hex}</span><span class="asc">${asc}</span></div>`;
		}
		rowsEl.innerHTML = html;

		// Same span layout as a row, so the column labels line up with the bytes.
		let head = '';
		for (let i = 0; i < st.bpr; i++) {
			head += `<span class="b${i % 8 === 7 && i !== st.bpr - 1 ? ' gap' : ''}">${HEX[i & 0xff]}</span>`;
		}
		header.innerHTML = `<span class="off">${' '.repeat(width)}</span><span class="hex">${head}</span><span class="asc nb">ASCII</span>`;

		renderInspector();
		renderStatus(width);
		vscode.setState({
			cursor: st.cursor,
			anchor: st.anchor,
			firstRow: st.firstRow,
			bpr: st.bpr,
			bprOverride: st.bprOverride,
			column: st.column,
			endian: st.endian,
			showInspector: st.showInspector,
			lastQuery,
		});
	}

	function renderStatus(width) {
		statusMode.textContent = st.mode.toUpperCase();
		statusMode.className = st.mode;
		const cur = st.cursor;
		const sel = selHi() - selLo() + 1;
		let pos = `${st.column === 'hex' ? 'HEX' : 'ASCII'}  0x${cur.toString(16).toUpperCase().padStart(width, '0')} (${cur})`;
		if (sel > 1) {
			pos += `  sel ${sel} B`;
		}
		pos += `  size ${st.len.toLocaleString()} B`;
		if (st.visual) {
			pos += '  VISUAL';
		}
		statusPos.textContent = pos;
		statusMsg.textContent = st.message;
	}

	function renderInspector() {
		inspector.hidden = !st.showInspector;
		if (!st.showInspector) {
			return;
		}
		const bytes = [];
		for (let i = 0; i < 8; i++) {
			const b = st.cursor + i < viewLen() ? byteAt(st.cursor + i) : undefined;
			if (b === undefined) {
				break;
			}
			bytes.push(b);
		}
		const le = st.endian === 'le';
		const view = new DataView(new Uint8Array(8).buffer);
		bytes.forEach((b, i) => view.setUint8(i, b));
		const row = (k, n, f) => `<span class="k">${k}</span>${bytes.length >= n ? esc2(f()) : '—'}\n`;
		let out = `<span class="title">Inspector (${le ? 'LE' : 'BE'}, e toggles)</span>\n`;
		out += row('bin', 1, () => bytes[0].toString(2).padStart(8, '0'));
		out += row('u8', 1, () => String(view.getUint8(0)));
		out += row('i8', 1, () => String(view.getInt8(0)));
		out += row('u16', 2, () => String(view.getUint16(0, le)));
		out += row('i16', 2, () => String(view.getInt16(0, le)));
		out += row('u32', 4, () => String(view.getUint32(0, le)));
		out += row('i32', 4, () => String(view.getInt32(0, le)));
		out += row('u64', 8, () => view.getBigUint64(0, le).toString());
		out += row('i64', 8, () => view.getBigInt64(0, le).toString());
		out += row('f32', 4, () => fmtFloat(view.getFloat32(0, le)));
		out += row('f64', 8, () => fmtFloat(view.getFloat64(0, le)));
		out += row('char', 1, () => (bytes[0] >= 0x20 && bytes[0] < 0x7f ? `'${String.fromCharCode(bytes[0])}'` : `\\x${HEX[bytes[0]]}`));
		inspector.innerHTML = out;
	}

	function esc2(s) {
		return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	}

	function fmtFloat(x) {
		return Number.isFinite(x) ? String(Number(x.toPrecision(9))) : String(x);
	}

	let measuredFont = '';
	function measureRow() {
		const size = getComputedStyle(document.body).fontSize;
		if (size === measuredFont) {
			return;
		}
		measuredFont = size;
		st.rowH = Math.max(14, Math.ceil(parseFloat(size) * 1.5));
		document.documentElement.style.setProperty('--row-h', st.rowH + 'px');
	}

	helpEl.textContent = `rexeditor hex editor keys (Esc or ? closes)

View mode
  Arrows / h j k l     move (Shift or v extends the selection)
  PgUp / PgDn          page up / down
  Home / End           start / end of row;  Ctrl+Home / Ctrl+End  file start / end
  g / G                first byte / end of file
  Tab                  switch between hex and ASCII columns
  i                    enter Overwrite mode (i again: Insert mode)
  Insert               enter Insert mode / toggle Overwrite and Insert
  : or Ctrl+G          go to offset (decimal or 0x hex)
  / or Ctrl+F          search: DE AD ?? EF, text:abc, itext:abc
  n / N / F3           next / previous match
  y / Y / A            copy selection as hex / spaced hex / ASCII (Ctrl+C also copies)
  e                    toggle inspector endianness;  p  show/hide inspector
  + / - / 0            bytes per row up / down / reset
  u                    undo (Ctrl+Z / Ctrl+Y also work)
  S                    Save As (Ctrl+S saves)

Overwrite / Insert mode
  0-9 a-f              type hex digits in the hex column (two per byte)
  any printable key    type text in the ASCII column
  Backspace / Delete   delete the selected bytes
  Ctrl+V               paste hex (hex column) or text (ASCII column)
  Esc                  discard a half-typed byte, then return to View mode`;

	vscode.postMessage({ type: 'ready' });
})();
