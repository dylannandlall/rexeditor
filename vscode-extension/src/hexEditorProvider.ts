import * as vscode from 'vscode';
import { HexDocument } from './hexDocument';
import { findNext, parseQuery } from './core/search';

/** Messages posted by the webview (see media/hexEditor.js). */
type FromWebview =
	| { type: 'ready' }
	| { type: 'read'; reqId: number; offset: number; length: number }
	| { type: 'edit'; offset: number; deleteCount: number; data: number[] }
	| { type: 'undo' }
	| { type: 'redo' }
	| { type: 'saveAs' }
	| { type: 'search'; query: string; from: number; forward: boolean; inclusive: boolean }
	| { type: 'copy'; offset: number; length: number; format: 'hex' | 'spaced' | 'ascii' }
	| { type: 'error'; message: string };

/** Largest copy we put on the clipboard. */
const MAX_COPY = 16 * 1024 * 1024;
/** Largest single read a webview may request (it only asks for what's on screen). */
const MAX_READ = 1024 * 1024;

export class HexEditorProvider implements vscode.CustomEditorProvider<HexDocument> {
	static readonly viewType = 'rexeditor.hexEditor';

	private readonly _onDidChangeCustomDocument = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<HexDocument>>();
	readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

	/** Webviews per document, so a split editor stays in sync. */
	private readonly webviews = new Map<string, Set<vscode.WebviewPanel>>();
	private activePanel: vscode.WebviewPanel | undefined;
	/** Open documents by URI (used by commands and integration tests). */
	private readonly documents = new Map<string, HexDocument>();

	constructor(private readonly context: vscode.ExtensionContext) {}

	static register(context: vscode.ExtensionContext): HexEditorProvider {
		const provider = new HexEditorProvider(context);
		context.subscriptions.push(
			vscode.window.registerCustomEditorProvider(HexEditorProvider.viewType, provider, {
				webviewOptions: { retainContextWhenHidden: false },
				supportsMultipleEditorsPerDocument: true,
			}),
		);
		return provider;
	}

	getDocument(uri: vscode.Uri): HexDocument | undefined {
		return this.documents.get(uri.toString());
	}

	/** Sends a command (e.g. open the go-to prompt) to the focused hex editor. */
	sendToActive(command: 'goto' | 'find'): boolean {
		if (!this.activePanel) {
			return false;
		}
		void this.activePanel.webview.postMessage({ type: 'command', command });
		return true;
	}

	async openCustomDocument(
		uri: vscode.Uri,
		context: vscode.CustomDocumentOpenContext,
		_token: vscode.CancellationToken,
	): Promise<HexDocument> {
		const document = await HexDocument.create(uri, context.backupId);
		const key = uri.toString();
		this.documents.set(key, document);
		const subscription = document.onDidChangeDocument((e) => this._onDidChangeCustomDocument.fire(e));
		document.onDidDispose(() => {
			subscription.dispose();
			if (this.documents.get(key) === document) {
				this.documents.delete(key);
			}
		});
		return document;
	}

	async resolveCustomEditor(document: HexDocument, panel: vscode.WebviewPanel, _token: vscode.CancellationToken): Promise<void> {
		const key = document.uri.toString();
		let panels = this.webviews.get(key);
		if (!panels) {
			panels = new Set();
			this.webviews.set(key, panels);
		}
		panels.add(panel);

		const webview = panel.webview;
		webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')] };
		webview.html = this.html(webview);

		const post = (message: unknown) => void webview.postMessage(message);
		const contentSub = document.onDidChangeContent((change) => post({ type: 'changed', ...change }));
		const configSub = vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('rexeditor.hex')) {
				post({ type: 'config', ...readConfig() });
			}
		});

		if (panel.active) {
			this.activePanel = panel;
		}
		panel.onDidChangeViewState(() => {
			if (panel.active) {
				this.activePanel = panel;
			} else if (this.activePanel === panel) {
				this.activePanel = undefined;
			}
		});
		panel.onDidDispose(() => {
			contentSub.dispose();
			configSub.dispose();
			panels?.delete(panel);
			if (panels?.size === 0) {
				this.webviews.delete(key);
			}
			if (this.activePanel === panel) {
				this.activePanel = undefined;
			}
		});

		webview.onDidReceiveMessage((message: FromWebview) => this.onMessage(document, message, post));
	}

	private async onMessage(document: HexDocument, message: FromWebview, post: (m: unknown) => void): Promise<void> {
		const model = document.model;
		switch (message.type) {
			case 'ready':
				post({ type: 'init', length: model.length, fileName: basename(document.uri), ...readConfig() });
				return;
			case 'read': {
				const bytes = model.read(message.offset, Math.min(message.length, MAX_READ));
				post({ type: 'data', reqId: message.reqId, offset: message.offset, length: model.length, bytes: Array.from(bytes) });
				return;
			}
			case 'edit':
				document.applyEdit(message.offset, message.deleteCount, Uint8Array.from(message.data));
				return;
			case 'undo':
				await vscode.commands.executeCommand('undo');
				return;
			case 'redo':
				await vscode.commands.executeCommand('redo');
				return;
			case 'saveAs':
				await vscode.commands.executeCommand('workbench.action.files.saveAs');
				return;
			case 'search': {
				const pattern = parseQuery(message.query);
				if (typeof pattern === 'string') {
					post({ type: 'searchResult', offset: -1, length: 0, message: pattern });
					return;
				}
				const offset = findNext(model, pattern, message.from, message.forward, message.inclusive);
				post({
					type: 'searchResult',
					offset,
					length: pattern.bytes.length,
					message: offset < 0 ? `No match for ${pattern.description}` : `Match for ${pattern.description} at 0x${offset.toString(16).toUpperCase()}`,
				});
				return;
			}
			case 'copy': {
				const length = Math.min(message.length, MAX_COPY);
				const bytes = model.read(message.offset, length);
				await vscode.env.clipboard.writeText(formatBytes(bytes, message.format));
				const truncated = length < message.length ? ' (truncated to 16 MiB)' : '';
				post({ type: 'status', message: `Copied ${bytes.length} byte(s) as ${message.format}${truncated}` });
				return;
			}
			case 'error':
				void vscode.window.showErrorMessage(`rexeditor hex editor: ${message.message}`);
				return;
		}
	}

	saveCustomDocument(document: HexDocument, cancellation: vscode.CancellationToken): Thenable<void> {
		return document.save(cancellation);
	}

	saveCustomDocumentAs(document: HexDocument, destination: vscode.Uri, cancellation: vscode.CancellationToken): Thenable<void> {
		return document.saveAs(destination, cancellation);
	}

	revertCustomDocument(document: HexDocument, cancellation: vscode.CancellationToken): Thenable<void> {
		return document.revert(cancellation);
	}

	backupCustomDocument(
		document: HexDocument,
		context: vscode.CustomDocumentBackupContext,
		cancellation: vscode.CancellationToken,
	): Thenable<vscode.CustomDocumentBackup> {
		return document.backup(context.destination, cancellation);
	}

	private html(webview: vscode.Webview): string {
		const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', file));
		const nonce = makeNonce();
		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${media('hexEditor.css')}" rel="stylesheet">
<title>rexeditor Hex Editor</title>
</head>
<body>
<div id="app">
  <div id="header"></div>
  <div id="main">
    <div id="scroller" tabindex="0"><div id="rows"></div><div id="spacer"></div></div>
    <div id="inspector"></div>
  </div>
  <div id="prompt" hidden><label id="prompt-label"></label><input id="prompt-input" spellcheck="false" autocomplete="off"></div>
  <div id="status"><span id="status-mode"></span><span id="status-pos"></span><span id="status-msg"></span></div>
  <div id="help" hidden></div>
</div>
<script nonce="${nonce}" src="${media('hexEditor.js')}"></script>
</body>
</html>`;
	}
}

function readConfig(): { bytesPerRow: number; byteColoring: string } {
	const config = vscode.workspace.getConfiguration('rexeditor.hex');
	const bpr = Math.round(config.get<number>('bytesPerRow', 16));
	return { bytesPerRow: Math.max(1, Math.min(64, bpr || 16)), byteColoring: config.get<string>('byteColoring', 'plain') };
}

export function formatBytes(bytes: Uint8Array, format: 'hex' | 'spaced' | 'ascii'): string {
	if (format === 'ascii') {
		return Array.from(bytes, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
	}
	const hex = Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0'));
	return hex.join(format === 'spaced' ? ' ' : '');
}

function basename(uri: vscode.Uri): string {
	const parts = uri.path.split('/');
	return parts[parts.length - 1] || uri.path;
}

function makeNonce(): string {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let out = '';
	for (let i = 0; i < 32; i++) {
		out += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return out;
}
