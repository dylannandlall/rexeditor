import * as vscode from 'vscode';
import { HexEditorProvider } from './hexEditorProvider';

/** Returned from activate() so integration tests can reach open documents. */
export interface RexHexApi {
	provider: HexEditorProvider;
}

export function activate(context: vscode.ExtensionContext): RexHexApi {
	const provider = HexEditorProvider.register(context);

	context.subscriptions.push(
		vscode.commands.registerCommand('rexeditor.openHexEditor', async (uri?: vscode.Uri) => {
			const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
			if (!target) {
				void vscode.window.showInformationMessage('Open or select a file to view it in the rexeditor hex editor.');
				return;
			}
			await vscode.commands.executeCommand('vscode.openWith', target, HexEditorProvider.viewType);
		}),
		vscode.commands.registerCommand('rexeditor.goToOffset', () => provider.sendToActive('goto')),
		vscode.commands.registerCommand('rexeditor.find', () => provider.sendToActive('find')),
	);
	return { provider };
}

export function deactivate(): void {
	// Nothing to clean up: everything is registered on context.subscriptions.
}
