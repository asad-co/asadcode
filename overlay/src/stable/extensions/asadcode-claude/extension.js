// @ts-check
'use strict';

const vscode = require('vscode');
const { findClaude } = require('./claude');
const { generateCommitMessage } = require('./commit');
const { ClaudePanel } = require('./panel');
const { startTools } = require('./tools/server');

const EXTENSION_ID = 'Anthropic.claude-code';
const EXTENSION_VIEW = 'claudeVSCodeSidebarSecondary';
const PANEL_VIEW = 'asadcode.claude';
/** Set once Claude has been shown, so closing or uninstalling it later is respected. */
const SETUP_DONE = 'claudeSetupDone';

/**
 * Shows Claude on the right, using what the machine already has:
 * 1. the Claude Code extension, if it is installed;
 * 2. otherwise the installed `claude` command, in this extension's own panel;
 * 3. only if there is neither, it installs the extension.
 * @param {vscode.ExtensionContext} context
 */
async function activate(context) {
	context.subscriptions.push(vscode.commands.registerCommand('asadcode.generateCommitMessage', async (...args) => {
		try {
			await generateCommitMessage(...args);
		} catch (error) {
			vscode.window.showErrorMessage(`Could not write a commit message: ${error instanceof Error ? error.message : error}`);
		}
	}));

	const claude = vscode.extensions.getExtension(EXTENSION_ID) ? undefined : findClaude();
	const open = claude ? await usePanel(context, claude) : () => useExtension();

	context.subscriptions.push(vscode.commands.registerCommand('asadcode.openClaude', () => attempt(open)));

	if (context.globalState.get(SETUP_DONE)) {
		return;
	}
	const setUp = async () => {
		if (await attempt(open)) {
			await context.globalState.update(SETUP_DONE, true);
		}
	};
	// The panel is safe to show in Restricted Mode: it waits for trust itself. The extension
	// can't run there, and installing it raises a trust dialog.
	if (claude || vscode.workspace.isTrusted) {
		return setUp();
	}
	context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(setUp));
}

/** @param {vscode.ExtensionContext} context @param {string} claude */
async function usePanel(context, claude) {
	const tools = await testingTools();
	const panel = new ClaudePanel(context.extensionUri, claude, tools);
	context.subscriptions.push(
		...(tools ? [tools] : []),
		panel,
		vscode.window.registerWebviewViewProvider(PANEL_VIEW, panel, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.commands.registerCommand('asadcode.restartClaude', () => panel.start()),
		vscode.workspace.onDidGrantWorkspaceTrust(() => panel.start())
	);
	await vscode.commands.executeCommand('setContext', 'asadcode.claudePanel', true);
	return async () => {
		await vscode.commands.executeCommand(`${PANEL_VIEW}.focus`);
		panel.focus();
	};
}

/** Claude still works without them, so a failure here only costs the tools. */
async function testingTools() {
	if (!vscode.workspace.getConfiguration('asadcode').get('testingTools.enabled', true)) {
		return;
	}
	try {
		return await startTools();
	} catch (error) {
		console.error('AsadCode testing tools did not start', error);
	}
}

async function useExtension() {
	if (!vscode.extensions.getExtension(EXTENSION_ID)) {
		await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: 'Installing Claude Code (about 180 MB)…' },
			async () => {
				await vscode.commands.executeCommand('workbench.extensions.installExtension', EXTENSION_ID);
				await waitForExtension();
			}
		);
	}
	await vscode.commands.executeCommand(`${EXTENSION_VIEW}.focus`);
}

/** @param {() => Promise<void>} open @returns {Promise<boolean>} */
async function attempt(open) {
	try {
		await open();
		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// Not awaited: activation must not hang on an unanswered notification.
		vscode.window.showErrorMessage(`Could not open Claude: ${message}`, 'Retry').then(choice => {
			if (choice) {
				return vscode.commands.executeCommand('asadcode.openClaude');
			}
		});
		return false;
	}
}

/** The install command can return before the extension host knows about the extension. */
async function waitForExtension() {
	for (let i = 0; i < 60; i++) {
		if (vscode.extensions.getExtension(EXTENSION_ID)) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, 500));
	}
	throw new Error('it was installed but did not load. Restart AsadCode.');
}

module.exports = { activate };
