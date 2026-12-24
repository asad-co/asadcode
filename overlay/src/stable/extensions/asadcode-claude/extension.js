// @ts-check
'use strict';

const vscode = require('vscode');

const CLAUDE_ID = 'Anthropic.claude-code';
const CLAUDE_VIEW = 'claudeVSCodeSidebarSecondary';
/** Set once Claude is set up, so uninstalling or closing it later is respected. */
const SETUP_DONE = 'claudeSetupDone';

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	context.subscriptions.push(
		vscode.commands.registerCommand('asadcode.openClaude', () => setUp(context))
	);

	if (context.globalState.get(SETUP_DONE)) {
		return;
	}
	if (vscode.workspace.isTrusted) {
		return setUp(context);
	}
	// Claude Code can't run in Restricted Mode, and installing it there raises a trust dialog.
	context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => setUp(context)));
}

/** @param {vscode.ExtensionContext} context */
async function setUp(context) {
	try {
		if (!vscode.extensions.getExtension(CLAUDE_ID)) {
			await vscode.window.withProgress(
				{ location: vscode.ProgressLocation.Notification, title: 'Installing Claude Code…' },
				async () => {
					await vscode.commands.executeCommand('workbench.extensions.installExtension', CLAUDE_ID);
					await waitForClaude();
				}
			);
		}
		await vscode.commands.executeCommand(`${CLAUDE_VIEW}.focus`);
		await context.globalState.update(SETUP_DONE, true);
	} catch (error) {
		const retry = 'Retry';
		const message = error instanceof Error ? error.message : String(error);
		// Not awaited: activation must not hang on an unanswered notification.
		vscode.window.showErrorMessage(`Could not set up Claude Code: ${message}`, retry).then(choice => {
			if (choice === retry) {
				return setUp(context);
			}
		});
	}
}

/** The install command can return before the extension host knows about the extension. */
async function waitForClaude() {
	for (let i = 0; i < 60; i++) {
		if (vscode.extensions.getExtension(CLAUDE_ID)) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, 500));
	}
	throw new Error('it was installed but did not load. Restart AsadCode.');
}

module.exports = { activate };
