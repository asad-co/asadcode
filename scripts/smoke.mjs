// Launches an unpacked AsadCode with a fresh profile and checks what it promises.
// usage: node scripts/smoke.mjs <app folder> <installed|missing>
//   installed: `claude` is on this machine, so AsadCode must run it and download nothing
//              (in a folder that is only trusted once the window is open)
//   missing:   it isn't, so AsadCode must install the Claude Code extension
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [appFolder, mode] = process.argv.slice(2);
assert(['installed', 'missing'].includes(mode), 'mode must be installed or missing');
const windows = process.platform === 'win32';
const PORT = 9333;
const out = path.resolve('smoke');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asadcode-smoke-'));
const extensions = path.join(profile, 'extensions');
const project = path.join(profile, 'project');
fs.mkdirSync(project);
fs.mkdirSync(out, { recursive: true });

const resources = path.join(appFolder, 'resources', 'app');
const product = JSON.parse(fs.readFileSync(path.join(resources, 'product.json'), 'utf8'));
assert.equal(product.updateUrl, undefined, 'an update server is configured');
for (const file of ['commit.js', 'tools/server.js', 'tools/mcp.json', 'tools/desktop.cs']) {
	assert(fs.existsSync(path.join(resources, 'extensions', 'asadcode-claude', file)), `${file} was not packaged`);
}
assert(!fs.readdirSync(path.join(resources, 'extensions')).some(name => /copilot/i.test(name)), 'Copilot is bundled');

const app = spawn(path.join(appFolder, windows ? 'AsadCode.exe' : 'asadcode'), [
	'--user-data-dir', path.join(profile, 'data'),
	'--extensions-dir', extensions,
	`--remote-debugging-port=${PORT}`,
	'--new-window',
	...(mode === 'installed' ? [project] : []),
	// CI runners block Electron's sandbox and have no GPU.
	...(windows ? [] : ['--no-sandbox', '--disable-gpu'])
], { stdio: 'ignore' });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const downloaded = () => fs.existsSync(extensions) && fs.readdirSync(extensions).some(name => /claude-code/i.test(name));

async function call(target, method, params = {}) {
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
	const reply = new Promise(resolve => { socket.onmessage = event => resolve(JSON.parse(event.data)); });
	socket.send(JSON.stringify({ id: 1, method, params }));
	const { result } = await reply;
	socket.close();
	return result;
}
const evaluate = async (target, expression) =>
	(await call(target, 'Runtime.evaluate', { expression, returnByValue: true })).result.value;

/** Polls until check returns something, for at most the given number of seconds. */
async function until(what, seconds, check) {
	for (let i = 0; i < seconds; i++) {
		const value = await check().catch(() => undefined);
		if (value) {
			return value;
		}
		await sleep(1000);
	}
	throw new Error(`timed out: ${what}`);
}

const workbench = async () => (await targets()).find(t => t.type === 'page' && t.url.includes('workbench'));
/** Clicks the visible element whose text matches exactly. */
const click = text => until(`"${text}" could be clicked`, 30, async () => {
	const target = await workbench();
	const point = await evaluate(target, `(() => {
		const element = [...document.querySelectorAll('a, .monaco-button')].find(e => e.innerText.trim() === '${text}' && e.offsetParent);
		const box = element?.getBoundingClientRect();
		return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	})()`);
	if (point) {
		for (const type of ['mousePressed', 'mouseReleased']) {
			await call(target, 'Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
		}
	}
	return point;
});

/** Our panel's page, and the text it shows. */
async function panel() {
	for (const target of (await targets()).filter(t => t.url.includes('extensionId=asadcode.asadcode-claude'))) {
		const text = await evaluate(target, `(() => {
			const page = document.querySelector('iframe')?.contentDocument;
			const message = page?.getElementById('message');
			return message && !message.hidden ? message.textContent : page?.querySelector('.xterm-rows')?.innerText;
		})()`);
		if (text !== undefined) {
			return { target, text };
		}
	}
}

const sideBarTitle = async () => evaluate(await workbench(), `document.querySelector('.part.auxiliarybar .title')?.innerText`);

let failure;
try {
	await until('the window opened', 60, workbench);
	if (mode === 'installed') {
		await until('the panel waited for trust', 60, async () => /trust this folder/.test((await panel()).text));
		await click('Manage');
		await click('Trust');
		const { target, text } = await until('claude started in the panel', 60, async () => {
			const shown = await panel();
			return /enter to continue/i.test(shown.text) && shown;
		});
		console.log(text.replace(/\n{2,}/g, '\n'));
		await evaluate(target, `document.querySelector('iframe').contentWindow.focus(); document.querySelector('iframe').contentDocument.querySelector('.xterm-helper-textarea').focus()`);
		for (const type of ['rawKeyDown', 'char', 'keyUp']) {
			await call(target, 'Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'char' ? { text: '\r' } : {}) });
		}
		await until('claude reacted to the Enter key', 20, async () => {
			const now = (await panel()).text;
			return now.trim() && !/text style/i.test(now);
		});
		await sleep(10_000);
		assert(!downloaded(), 'it downloaded the Claude Code extension although claude is installed');
		assert.match(await sideBarTitle(), /claude/i);
	} else {
		await until('the extension was installed', 120, async () => downloaded());
		await until('its panel opened', 30, async () => /claude code/i.test(await sideBarTitle()));
	}
	assert(!/copilot/i.test(await evaluate(await workbench(), 'document.body.innerText')), 'Copilot is visible');
} catch (error) {
	failure = error;
}
try {
	const { data } = await call(await workbench(), 'Page.captureScreenshot', { format: 'png' });
	fs.writeFileSync(path.join(out, `${process.platform}-${mode}.png`), Buffer.from(data, 'base64'));
} catch (error) {
	console.error('no screenshot:', error.message);
}
app.kill();
if (failure) {
	const logs = path.join(profile, 'data', 'logs');
	if (fs.existsSync(logs)) {
		fs.cpSync(logs, path.join(out, `logs-${process.platform}-${mode}`), { recursive: true });
	}
	console.error(`FAIL (${mode}): ${failure.message}`);
	process.exit(1);
}
console.log(`Passed: Claude ${mode}`);
process.exit(0);
