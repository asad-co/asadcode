// @ts-check
'use strict';

const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');
const { environment } = require('../claude');
const { tool } = require('./schema');

const REF = /** @type {[string, string]} */ (['string', 'Element ref from app_snapshot, such as a12']);
const TOOLS = [
	tool('app_launch', 'Start a Windows desktop app to test, and wait for its window. "dotnet" with arguments "run --project ..." works too.', {
		path: ['string', 'Absolute path of the .exe, or a command on the PATH'], arguments: ['string', '?Command line arguments'],
		folder: ['string', '?Folder to start it in'], seconds: ['number', '?How long to wait for a window. Default 30, up to 100']
	}),
	tool('app_attach', 'Test an app that is already running. The other app_ tools work on one app at a time: the last one launched or attached.', {
		process: ['string', 'Process name, such as DrawingChecker. Use this for a browser too if the app opens one, for example to sign in'], title: ['string', '?Part of the window title, if several are running']
	}),
	tool('app_snapshot', 'The app\'s open windows as text: every visible element with its type, name, state and ref.', {
		ref: ['string', '?Only show what is inside this element']
	}, true),
	tool('app_screenshot', 'Picture of the app\'s front window, or of the window you give the ref of.', { ref: ['string', '?Ref of a window from app_snapshot'] }, true),
	tool('app_click', 'Press an element. It works without moving the mouse where the app allows that. Give x and y instead of a ref to click a point in the last app_screenshot.', {
		ref: [REF[0], `?${REF[1]}`], x: ['number', '?Pixels from the left of the last screenshot'], y: ['number', '?Pixels from the top of the last screenshot'],
		button: [['left', 'right'], '?Default left. Right uses the real mouse'], double: ['boolean', '?Double-click with the real mouse'],
		mouse: ['boolean', '?Use the real mouse, if a plain click had no effect']
	}),
	tool('app_type', 'Replace the text of a field.', { ref: REF, text: ['string', 'New text. Empty clears the field'] }),
	tool('app_key', 'Press a key or a combination in the app.', { key: ['string', 'Such as Enter, Escape, Down, F5 or Ctrl+S'], ref: ['string', '?Element to focus first'] }),
	tool('app_scroll', 'Turn the mouse wheel over an element.', { ref: REF, clicks: ['number', 'Wheel steps. Positive is down'] }),
	tool('app_close', 'Close the tested app\'s windows, as the X button does.', { force: ['boolean', '?End the process instead. Unsaved work is lost'] })
];

/** Tests Windows apps through UI Automation, in a helper process that Windows' own PowerShell compiles and runs. */
class DesktopTools {
	constructor() {
		this.tools = TOOLS;
		/** Processes Claude may touch. Kept here so they survive a restart of the helper. @type {number[]} */
		this.allowed = [];
		/** @type {import('child_process').ChildProcessWithoutNullStreams | undefined} */
		this.helper = undefined;
		/** @type {{ resolve(value: any): void, reject(error: Error): void } | undefined} */
		this.waiting = undefined;
	}

	/** @param {string} name @param {any} args */
	async call(name, args) {
		const reply = await this.ask({ ...args, command: name, allowed: this.allowed });
		if (reply.allowed) {
			this.allowed = reply.allowed;
		}
		if (reply.error) {
			throw new Error(reply.error);
		}
		return reply.image ? [{ type: 'image', data: reply.image, mimeType: 'image/png' }, reply.text] : reply.text;
	}

	/** @param {object} request @returns {Promise<any>} */
	ask(request) {
		const helper = this.helper ??= this.start();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.stop();
				reject(new Error('The app did not respond for two minutes. It may be frozen.'));
			}, 120_000);
			/** @param {(value: any) => void} done */
			const settle = done => (/** @type {any} */ value) => { clearTimeout(timer); this.waiting = undefined; done(value); };
			this.waiting = { resolve: settle(resolve), reject: settle(reject) };
			helper.stdin.write(`${Buffer.from(JSON.stringify(request), 'utf8').toString('base64')}\n`);
		});
	}

	start() {
		const source = path.join(__dirname, 'desktop.cs').replace(/'/g, "''");
		const assemblies = 'UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,System.Management,System.Web.Extensions';
		const script = `$ErrorActionPreference='Stop'; Add-Type -Path '${source}' -ReferencedAssemblies ${assemblies}; [AsadCode.Desktop]::Run()`;
		const helper = spawn(
			path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
			['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
			{ env: { ...environment(), PSModulePath: undefined }, windowsHide: true }
		);
		let errors = '';
		helper.stderr.setEncoding('utf8').on('data', data => errors = (errors + data).slice(-2000));
		helper.stdin.on('error', () => { }); // 'close' reports it
		readline.createInterface({ input: helper.stdout }).on('line', line => {
			if (line.startsWith('>')) {
				this.waiting?.resolve(JSON.parse(Buffer.from(line.slice(1), 'base64').toString('utf8')));
			}
		});
		const ended = (/** @type {string} */ reason) => {
			if (this.helper === helper) {
				this.helper = undefined;
				this.waiting?.reject(new Error(`The desktop helper stopped: ${reason}`));
			}
		};
		helper.on('error', error => ended(error.message));
		helper.on('close', code => ended(errors.trim() || `code ${code}`));
		return helper;
	}

	stop() {
		const helper = this.helper;
		this.helper = undefined;
		helper?.kill();
	}

	dispose() {
		this.stop();
	}
}

module.exports = { DesktopTools };
