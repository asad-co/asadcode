// @ts-check
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

/** Finds a Claude Code that is already on this machine. @returns {string | undefined} */
function findClaude() {
	const windows = process.platform === 'win32';
	const home = os.homedir();
	const names = windows ? ['claude.exe', 'claude.cmd'] : ['claude'];
	const folders = [
		...(process.env.PATH ?? '').split(path.delimiter),
		// An app started from the desktop may not get the shell's PATH.
		path.join(home, '.local', 'bin'),
		path.join(home, '.claude', 'local'),
		...(windows
			? [path.join(process.env.APPDATA ?? '', 'npm')]
			: ['/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.npm-global', 'bin')])
	];
	for (const folder of folders) {
		if (!path.isAbsolute(folder)) {
			continue;
		}
		for (const name of names) {
			const file = path.join(folder, name);
			try {
				fs.accessSync(file, fs.constants.X_OK);
				if (fs.statSync(file).isFile()) {
					return file;
				}
			} catch {
				// not here
			}
		}
	}
}

/** The editor's own terminal backend, so nothing native has to be shipped twice. */
function loadPty() {
	const errors = [];
	for (const folder of ['node_modules', 'node_modules.asar.unpacked', 'node_modules.asar']) {
		try {
			return require(path.join(vscode.env.appRoot, folder, 'node-pty'));
		} catch (error) {
			errors.push(error instanceof Error ? error.message : String(error));
		}
	}
	throw new Error(errors.join('\n'));
}

function environment() {
	/** @type {Record<string, string>} */
	const env = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !/^(ELECTRON_|VSCODE_|CLAUDECODE$|TERM_PROGRAM)/.test(key)) {
			env[key] = value;
		}
	}
	env.TERM = 'xterm-256color';
	env.COLORTERM = 'truecolor';
	// Claude Code otherwise adds its editor extension by itself.
	env.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL = '1';
	return env;
}

/** Runs the installed Claude Code in a side bar view. @implements {vscode.WebviewViewProvider} */
class ClaudePanel {
	/** @param {vscode.Uri} extensionUri @param {string} claude */
	constructor(extensionUri, claude) {
		this.media = vscode.Uri.joinPath(extensionUri, 'media');
		this.claude = claude;
		this.size = { cols: 80, rows: 30 };
		/** @type {vscode.WebviewView | undefined} */
		this.view = undefined;
		/** @type {any} */
		this.process = undefined;
	}

	/** @param {vscode.WebviewView} view */
	resolveWebviewView(view) {
		this.view = view;
		view.webview.options = { enableScripts: true, localResourceRoots: [this.media] };
		view.webview.onDidReceiveMessage(message => this.receive(message));
		view.onDidDispose(() => {
			this.view = undefined;
			this.stop();
		});
		view.webview.html = this.html(view.webview);
	}

	/** @param {any} message */
	async receive(message) {
		switch (message.type) {
			case 'ready':
				this.size = { cols: message.cols, rows: message.rows };
				return this.start();
			case 'resize':
				this.size = { cols: message.cols, rows: message.rows };
				return this.process?.resize(message.cols, message.rows);
			case 'input':
				if (this.process) {
					return this.process.write(message.data);
				}
				return message.data === '\r' ? this.start() : undefined;
			case 'paste':
				return this.post({ type: 'paste', text: await vscode.env.clipboard.readText() });
			case 'copy':
				return vscode.env.clipboard.writeText(message.text);
			case 'open':
				if (/^https?:\/\//i.test(message.url)) {
					return vscode.env.openExternal(vscode.Uri.parse(message.url));
				}
		}
	}

	start() {
		if (!this.view) {
			return;
		}
		this.stop();
		if (!vscode.workspace.isTrusted) {
			return this.post({ type: 'message', text: 'Claude starts here once you trust this folder.' });
		}
		this.post({ type: 'reset' });
		const folder = vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === 'file');
		// npm's Windows launcher is a batch file, which only cmd.exe can run.
		const [file, args] = this.claude.toLowerCase().endsWith('.cmd')
			? [process.env.ComSpec ?? 'cmd.exe', `/d /s /c ""${this.claude}""`]
			: [this.claude, []];
		try {
			const child = loadPty().spawn(file, args, {
				name: 'xterm-256color',
				cwd: folder?.uri.fsPath ?? os.homedir(),
				env: environment(),
				...this.size
			});
			this.process = child;
			child.onData((/** @type {string} */ data) => {
				if (this.process === child) {
					this.post({ type: 'output', data });
				}
			});
			child.onExit(() => {
				if (this.process === child) {
					this.process = undefined;
					this.post({ type: 'output', data: '\r\n\x1b[2mClaude closed. Press Enter to start it again.\x1b[0m\r\n' });
				}
			});
		} catch (error) {
			this.post({ type: 'message', text: `Could not start ${this.claude}: ${error instanceof Error ? error.message : error}` });
		}
	}

	stop() {
		const child = this.process;
		this.process = undefined;
		try {
			child?.kill();
		} catch {
			// already gone
		}
	}

	focus() {
		this.post({ type: 'focus' });
	}

	dispose() {
		this.stop();
	}

	/** @param {object} message */
	post(message) {
		this.view?.webview.postMessage(message);
	}

	/** @param {vscode.Webview} webview */
	html(webview) {
		const nonce = crypto.randomBytes(16).toString('hex');
		const uri = (/** @type {string[]} */ ...parts) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, ...parts));
		return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri('xterm', 'xterm.css')}">
<link rel="stylesheet" href="${uri('panel.css')}">
</head>
<body>
<div id="terminal"></div>
<div id="message" hidden></div>
<script nonce="${nonce}" src="${uri('xterm', 'xterm.js')}"></script>
<script nonce="${nonce}" src="${uri('xterm', 'addon-fit.js')}"></script>
<script nonce="${nonce}" src="${uri('panel.js')}"></script>
</body>
</html>`;
	}
}

module.exports = { ClaudePanel, findClaude };
