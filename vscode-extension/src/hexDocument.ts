import * as vscode from 'vscode';
import { Edit, editKind, HexModel } from './core/hexModel';

/** Why the contents changed, so webviews know whether to move the cursor. */
export interface ContentChange {
	length: number;
	/** Offset to reveal (undo/redo/revert); undefined for edits a webview made itself. */
	reveal?: number;
}

/**
 * The custom document: owns the byte model and talks to VS Code's edit stack.
 * Every edit is reported to VS Code as one undoable step, which gives us the dirty
 * indicator, Ctrl+Z / Ctrl+Y, Save, Save As, Revert and hot-exit backups.
 */
export class HexDocument implements vscode.CustomDocument {
	static async create(uri: vscode.Uri, backupId: string | undefined): Promise<HexDocument> {
		const source = backupId ? vscode.Uri.parse(backupId) : uri;
		return new HexDocument(uri, await readFile(source));
	}

	readonly model: HexModel;

	private readonly _onDidDispose = new vscode.EventEmitter<void>();
	readonly onDidDispose = this._onDidDispose.event;

	private readonly _onDidChangeDocument = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<HexDocument>>();
	/** Consumed by the provider and forwarded to VS Code. */
	readonly onDidChangeDocument = this._onDidChangeDocument.event;

	private readonly _onDidChangeContent = new vscode.EventEmitter<ContentChange>();
	/** Consumed by webviews to refresh. */
	readonly onDidChangeContent = this._onDidChangeContent.event;

	private constructor(readonly uri: vscode.Uri, bytes: Uint8Array) {
		this.model = new HexModel(bytes);
	}

	dispose(): void {
		this._onDidDispose.fire();
		this._onDidDispose.dispose();
		this._onDidChangeDocument.dispose();
		this._onDidChangeContent.dispose();
	}

	/** Applies an edit coming from a webview and records it on VS Code's undo stack. */
	applyEdit(offset: number, deleteCount: number, data: Uint8Array): Edit | undefined {
		const edit = this.model.replace(offset, deleteCount, data);
		if (!edit) {
			return undefined;
		}
		this._onDidChangeContent.fire({ length: this.model.length });
		this._onDidChangeDocument.fire({
			document: this,
			label: labelFor(edit),
			undo: () => {
				const undone = this.model.undo();
				this._onDidChangeContent.fire({ length: this.model.length, reveal: undone?.offset });
			},
			redo: () => {
				const redone = this.model.redo();
				this._onDidChangeContent.fire({ length: this.model.length, reveal: redone?.offset });
			},
		});
		return edit;
	}

	async save(cancellation: vscode.CancellationToken): Promise<void> {
		await this.saveAs(this.uri, cancellation);
	}

	async saveAs(target: vscode.Uri, cancellation: vscode.CancellationToken): Promise<void> {
		const bytes = this.model.getBytes();
		if (cancellation.isCancellationRequested) {
			return;
		}
		await vscode.workspace.fs.writeFile(target, bytes);
	}

	async revert(_cancellation: vscode.CancellationToken): Promise<void> {
		this.model.reset(await readFile(this.uri));
		this._onDidChangeContent.fire({ length: this.model.length, reveal: 0 });
	}

	async backup(destination: vscode.Uri, cancellation: vscode.CancellationToken): Promise<vscode.CustomDocumentBackup> {
		await this.saveAs(destination, cancellation);
		return {
			id: destination.toString(),
			delete: async () => {
				try {
					await vscode.workspace.fs.delete(destination);
				} catch {
					// Already gone.
				}
			},
		};
	}
}

async function readFile(uri: vscode.Uri): Promise<Uint8Array> {
	if (uri.scheme === 'untitled') {
		return new Uint8Array(0);
	}
	return vscode.workspace.fs.readFile(uri);
}

function labelFor(edit: Edit): string {
	switch (editKind(edit)) {
		case 'insert':
			return `Insert ${edit.inserted.length} byte(s)`;
		case 'delete':
			return `Delete ${edit.removed.length} byte(s)`;
		case 'overwrite':
			return `Overwrite ${edit.inserted.length} byte(s)`;
		default:
			return 'Replace bytes';
	}
}
