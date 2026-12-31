// @ts-check
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { tool } = require('./schema');

const window = /** @type {any} */ (vscode.window); // the browser API is a proposal, so it isn't in the types
const REF = /** @type {[string, string]} */ (['string', 'Element ref from browser_snapshot, such as e12']);
const MAX_LINES = 600;
const DOWNLOADS = path.join(os.tmpdir(), 'asadcode-downloads');
/** Roles that only add noise to a snapshot. Their children are still shown. */
const PLAIN = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'presentation', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell']);
/** @type {Record<string, [string, number, string?]>} key: code, Windows key code, text it types */
const KEYS = {
	enter: ['Enter', 13, '\r'], tab: ['Tab', 9], escape: ['Escape', 27], esc: ['Escape', 27], backspace: ['Backspace', 8], delete: ['Delete', 46],
	space: ['Space', 32, ' '], arrowleft: ['ArrowLeft', 37], arrowup: ['ArrowUp', 38], arrowright: ['ArrowRight', 39], arrowdown: ['ArrowDown', 40],
	home: ['Home', 36], end: ['End', 35], pageup: ['PageUp', 33], pagedown: ['PageDown', 34]
};
/** @type {Record<string, number>} */
const MODIFIERS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };

const TOOLS = [
	tool('browser_open', 'Open a web page in the AsadCode test browser, or move the open one to a new address. Returns a snapshot.', { url: ['string', 'http or https address, such as http://localhost:3000'] }),
	tool('browser_snapshot', 'The page as text: every visible element with its role, name, state and ref. Prefer this to a screenshot for finding things.', {}, true),
	tool('browser_screenshot', 'Picture of the page as the user sees it. Its pixels match the x and y other tools take.', { full_page: ['boolean', '?Capture the whole page, not just the visible part'] }, true),
	tool('browser_click', 'Click an element, or a point if you give x and y instead of a ref (for a canvas or a drawing). A file this downloads is saved, and you get its path.', {
		ref: [REF[0], `?${REF[1]}`], x: ['number', '?Pixels from the left of the screenshot'], y: ['number', '?Pixels from the top of the screenshot'],
		button: [['left', 'right', 'middle'], '?Default left'], double: ['boolean', '?Double-click'],
		dialog: [['accept', 'dismiss'], '?How to answer an alert or confirm box this opens. Default dismiss']
	}),
	tool('browser_hover', 'Move the mouse over an element, to show a menu or tooltip.', { ref: REF }),
	tool('browser_drag', 'Drag with the left button from one point to another.', {
		from_x: ['number', 'Start, in screenshot pixels'], from_y: ['number', 'Start, in screenshot pixels'], to_x: ['number', 'End'], to_y: ['number', 'End']
	}),
	tool('browser_type', 'Replace the text of a field.', { ref: REF, text: ['string', 'New text. Empty clears the field'], submit: ['boolean', '?Press Enter afterwards'] }),
	tool('browser_key', 'Press a key or a combination in the page.', { key: ['string', 'Such as Enter, Escape, ArrowDown or Ctrl+A'] }),
	tool('browser_select', 'Choose an option in a <select> list.', { ref: REF, option: ['string', 'The option\'s text or value'] }),
	tool('browser_upload', 'Choose files in a file input. Give the ref of the input or of the button or label that opens it.', { ref: REF, files: ['strings', 'Absolute paths'] }),
	tool('browser_wait', 'Wait until text appears on the page, or disappears.', {
		text: ['string', 'Text to look for'], gone: ['boolean', '?Wait for it to disappear instead'], seconds: ['number', '?At most this long. Default 15, up to 120']
	}, true),
	tool('browser_close_tab', 'Close the current test tab.'),
	tool('browser_console', 'Console messages, uncaught errors and failed requests since the last call to this tool.', {}, true),
	tool('browser_eval', 'Run JavaScript in the page and return the result. For checking state, not for clicking or typing.', { expression: ['string', 'An expression. Promises are awaited'] }),
	tool('browser_resize', 'Set the page size, to test phone and tablet layouts. Leave out both to go back to normal.', {
		width: ['number', '?Pixels'], height: ['number', '?Pixels'], mobile: ['boolean', '?Behave like a phone browser']
	})
];

/** @param {number} ms */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One browser tab that Claude opened, or that a page of Claude's opened. */
class Page {
	/** @param {any} tab */
	constructor(tab) {
		this.tab = tab;
		this.nextId = 1;
		/** @type {Map<number, { resolve(value: any): void, reject(error: Error): void }>} */
		this.pending = new Map();
		/** @type {string[]} */
		this.log = [];
		this.errors = 0;
		/** @type {Set<string>} */
		this.requests = new Set();
		/** @type {Map<string, { method: string, url: string }>} */
		this.sent = new Map();
		this.loads = 0;
		/** Set by browser_resize. A mobile page takes touches instead of a mouse. @type {{ width: number, height: number, mobile: boolean } | undefined} */
		this.size = undefined;
		this.zoom = 1;
		/** @type {Map<string, { name: string, state: string }>} */
		this.downloads = new Map();
		this.dialog = 'dismiss';
		/** @type {string | undefined} */
		this.wantsTab = undefined;
		/** @type {string[]} */
		this.dialogs = [];
		/** @type {any} */
		this.session = undefined;
		/** @type {string | undefined} */
		this.sessionId = undefined;
	}

	async connect() {
		if (this.session) {
			return;
		}
		const session = await this.tab.startCDPSession();
		this.session = session;
		session.onDidReceiveMessage((/** @type {any} */ message) => this.receive(message));
		session.onDidClose(() => {
			if (this.session === session) {
				this.session = this.sessionId = undefined;
				this.pending.forEach(call => call.reject(new Error('The browser tab was closed.')));
				this.pending.clear();
			}
		});
		const { targetInfos } = await this.send('Target.getTargets');
		const target = targetInfos.find((/** @type {any} */ info) => info.type === 'page');
		if (!target) {
			throw new Error('The browser tab has no page.');
		}
		this.sessionId = (await this.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
		for (const domain of ['Page', 'Runtime', 'Network', 'Log', 'DOM', 'Accessibility']) {
			await this.send(`${domain}.enable`);
		}
	}

	/** @param {string} method @param {object} [params] @param {number} [timeout] @returns {Promise<any>} */
	send(method, params = {}, timeout = 30_000) {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`The page did not respond to ${method}.`));
			}, timeout);
			/** @param {(value: any) => void} done */
			const settle = done => (/** @type {any} */ value) => { clearTimeout(timer); this.pending.delete(id); done(value); };
			const call = { resolve: settle(resolve), reject: settle(reject) };
			this.pending.set(id, call);
			this.session.sendMessage({ id, method, params, sessionId: this.sessionId }).then(undefined, call.reject);
		});
	}

	/** @param {any} message */
	receive({ id, method, params, result, error }) {
		if (id !== undefined) {
			const call = this.pending.get(id);
			return error ? call?.reject(new Error(error.message)) : call?.resolve(result);
		}
		switch (method) {
			case 'Runtime.consoleAPICalled':
				return this.note(params.type, params.args.map((/** @type {any} */ arg) => arg.value ?? arg.description ?? arg.type).join(' '));
			case 'Runtime.exceptionThrown':
				return this.note('error', params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
			case 'Log.entryAdded':
				// Failed requests are noted below, with their method.
				return params.entry.source === 'network' ? undefined : this.note(params.entry.level, params.entry.text);
			case 'Network.requestWillBeSent':
				if (!['EventSource', 'WebSocket', 'Ping'].includes(params.type)) {
					this.requests.add(params.requestId);
				}
				this.sent.set(params.requestId, { method: params.request.method, url: params.request.url });
				return;
			case 'Network.responseReceived':
				if (params.response.status >= 400) {
					this.note('error', `${this.sent.get(params.requestId)?.method ?? 'GET'} ${params.response.url} answered ${params.response.status}`);
				}
				return;
			case 'Network.loadingFailed': {
				const request = this.sent.get(params.requestId);
				if (!params.canceled && request) {
					this.note('error', `${request.method} ${request.url} failed: ${params.errorText}`);
				}
			}
			// falls through
			case 'Network.loadingFinished':
				this.requests.delete(params.requestId);
				this.sent.delete(params.requestId);
				return;
			case 'Page.loadEventFired':
				this.loads++;
				return;
			case 'Page.downloadWillBegin':
				this.downloads.set(params.guid, { name: params.suggestedFilename, state: 'inProgress' });
				return;
			case 'Page.downloadProgress': {
				const download = this.downloads.get(params.guid);
				if (download) {
					download.state = params.state;
				}
				return;
			}
			case 'Page.windowOpen':
				if (/^https?:/i.test(params.url)) {
					this.wantsTab = params.url;
				}
				return;
			case 'Page.javascriptDialogOpening': {
				const accept = this.dialog === 'accept' || params.type === 'beforeunload';
				this.dialogs.push(`The page showed ${params.type === 'alert' ? 'an alert' : `a ${params.type} box`}: "${params.message}". It was ${accept ? 'accepted' : 'dismissed'}.`);
				this.send('Page.handleJavaScriptDialog', { accept, ...(params.defaultPrompt ? { promptText: params.defaultPrompt } : {}) }).catch(() => { });
			}
		}
	}

	/** @param {string} level @param {string} text */
	note(level, text) {
		this.errors += level === 'error' || level === 'assert' ? 1 : 0;
		this.log.push(`[${level}] ${text.slice(0, 2000)}`);
		this.log.splice(0, this.log.length - 300);
	}

	/** Waits until the page has stopped loading things, for a few seconds at most. */
	async settle(limit = 6000) {
		const end = Date.now() + limit;
		let quiet = 0;
		await sleep(150);
		while (Date.now() < end && quiet < 4) {
			quiet = this.requests.size ? 0 : quiet + 1;
			await sleep(100);
		}
		this.requests.clear(); // whatever is left is long polling
	}

	/** @param {string} expression */
	async evaluate(expression) {
		const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
		if (exceptionDetails) {
			throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
		}
		return result.value === undefined ? result.unserializableValue ?? result.description : result.value;
	}

	/** Calls a function with the element as `this`. @param {string} ref @param {Function} code @param {unknown[]} args */
	async onElement(ref, code, ...args) {
		const backendNodeId = Number(/^e(\d+)$/.exec(String(ref))?.[1]);
		if (!backendNodeId) {
			throw new Error(`"${ref}" is not a ref. Take a browser_snapshot and use a ref from it.`);
		}
		const { object } = await this.send('DOM.resolveNode', { backendNodeId }).catch(() => {
			throw new Error(`${ref} is no longer on the page. Take a new browser_snapshot.`);
		});
		const { result, exceptionDetails } = await this.send('Runtime.callFunctionOn', {
			objectId: object.objectId, functionDeclaration: code.toString(), arguments: args.map(value => ({ value })), returnByValue: true, userGesture: true
		});
		if (exceptionDetails) {
			throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text);
		}
		return result.value;
	}

	/** Scrolls the element into view and returns its middle. @param {string} ref */
	async locate(ref) {
		const found = await this.onElement(ref, /** @this {any} */ function () {
			const element = this.nodeType === 1 ? this : this.parentElement;
			if (!element?.isConnected) { return { problem: 'is no longer on the page. Take a new browser_snapshot' }; }
			element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
			const box = element.getBoundingClientRect();
			if (!box.width || !box.height) { return { problem: 'has no size, so it is not visible' }; }
			let x = box.x + box.width / 2;
			let y = box.y + box.height / 2;
			const top = element.getRootNode().elementFromPoint(x, y);
			const label = element.closest('label');
			const covered = top && !element.contains(top) && !top.contains(element) && !label?.contains(top)
				? `<${top.tagName.toLowerCase()}${top.id ? ` id="${top.id}"` : ''} class="${String(top.getAttribute('class') ?? '').slice(0, 80)}">` : undefined;
			for (let view = element.ownerDocument.defaultView; view.frameElement; view = view.parent) {
				const frame = view.frameElement.getBoundingClientRect();
				x += frame.x + view.frameElement.clientLeft;
				y += frame.y + view.frameElement.clientTop;
			}
			return { x, y, covered, disabled: element.matches(':disabled') };
		});
		if (found.problem) {
			throw new Error(`${ref} ${found.problem}.`);
		}
		return found;
	}

	/** @param {string} type @param {number} x @param {number} y @param {{ button?: string, buttons?: number, clickCount?: number }} [more] */
	mouse(type, x, y, more) {
		if (this.size?.mobile && more?.button === 'left') {
			const touch = /** @type {Record<string, string>} */ ({ mousePressed: 'touchStart', mouseMoved: 'touchMove', mouseReleased: 'touchEnd' })[type];
			// Unlike the mouse, touches are not corrected for the page's zoom, which follows the window's.
			const { zoom } = this;
			return this.send('Input.dispatchTouchEvent', { type: touch, touchPoints: touch === 'touchEnd' ? [] : [{ x: x / zoom, y: y / zoom }] });
		}
		return this.send('Input.dispatchMouseEvent', { type, x, y, ...more });
	}

	/**
	 * Without this a download opens a save dialog, which Claude can't see. Only on while a tool acts, so the user's own downloads still ask.
	 * @param {boolean} on
	 */
	catchDownloads(on) {
		return this.send('Page.setDownloadBehavior', on ? { behavior: 'allow', downloadPath: DOWNLOADS } : { behavior: 'default' });
	}

	/** Waits for downloads that have begun and says where they are. */
	async finishDownloads() {
		for (let i = 0; i < 600 && [...this.downloads.values()].some(download => download.state === 'inProgress'); i++) {
			await sleep(100);
		}
		const notes = [...this.downloads.values()].map(({ name, state }) => state === 'completed'
			? `Downloaded "${name}" to ${DOWNLOADS}.`
			: `The download of "${name}" ${state === 'canceled' ? 'was cancelled' : 'has not finished after a minute'}.`);
		this.downloads.clear();
		return notes;
	}

	/** @param {string} combination */
	async press(combination) {
		const parts = combination === '+' ? ['+'] : combination.split('+').map(part => part.trim());
		const name = parts.pop() ?? '';
		let modifiers = 0;
		for (const part of parts) {
			if (!MODIFIERS[part.toLowerCase()]) {
				throw new Error(`Unknown key "${part}".`);
			}
			modifiers |= MODIFIERS[part.toLowerCase()];
		}
		const known = KEYS[name.toLowerCase()];
		const functionKey = /^f([1-9]|1[0-2])$/i.exec(name);
		if (!known && !functionKey && [...name].length !== 1) {
			throw new Error(`Unknown key "${name}".`);
		}
		const typing = !(modifiers & 7);
		const upper = name.toUpperCase();
		const event = known ? { key: known[0] === 'Space' ? ' ' : known[0], code: known[0], windowsVirtualKeyCode: known[1], text: typing ? known[2] : undefined }
			: functionKey ? { key: upper, code: upper, windowsVirtualKeyCode: 111 + Number(functionKey[1]) }
				: { key: name, code: /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(name) ? `Digit${name}` : '', windowsVirtualKeyCode: /[A-Z0-9]/.test(upper) ? upper.charCodeAt(0) : 0, text: typing ? name : undefined };
		const commands = (modifiers & 6) && upper === 'A' ? { commands: ['selectAll'] } : {};
		await this.send('Input.dispatchKeyEvent', { type: event.text ? 'keyDown' : 'rawKeyDown', modifiers, ...event, ...commands });
		await this.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...event, text: undefined });
	}

	async snapshot() {
		/** @type {string[]} */
		const lines = [];
		/** @param {any} frame */
		const frames = frame => [frame.frame, ...(frame.childFrames ?? []).flatMap(frames)];
		for (const frame of frames((await this.send('Page.getFrameTree')).frameTree)) {
			const tree = await this.send('Accessibility.getFullAXTree', { frameId: frame.id }).catch(() => undefined);
			if (frame.parentId) {
				lines.push(`frame ${frame.url.slice(0, 150)}${tree ? '' : ' (from another site: use a screenshot and x, y)'}`);
			}
			if (tree) {
				describe(tree.nodes, lines);
			}
		}
		const total = lines.length;
		return `${await this.evaluate('`${document.title}\\n${location.href}`')}\n\n${lines.slice(0, MAX_LINES).join('\n')}${total > MAX_LINES ? `\n(${total - MAX_LINES} more lines. Use browser_eval to look further.)` : ''}`;
	}

	/**
	 * 0 by 0 means the size of the tab. AsadCode shrinks larger pages to fit and moves clicks to match, but keeps
	 * moving them after a plain "clear", so the size is never cleared.
	 * @param {{ width: number, height: number, mobile: boolean }} size
	 */
	async resize(size) {
		if (!this.size) {
			// A resized page always says 1.
			this.zoom = (await this.send('Page.getLayoutMetrics')).cssVisualViewport.zoom || 1;
		}
		this.size = size;
		await this.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 0 });
		await sleep(400); // it is laid out by the window, not the page
	}

	/** @param {boolean} [full] @returns {Promise<any[]>} */
	async screenshot(full) {
		if (this.size?.width) {
			return this.screenshotResized(full);
		}
		const { cssLayoutViewport: view, cssContentSize: content } = await this.send('Page.getLayoutMetrics');
		const ratio = await this.evaluate('devicePixelRatio');
		const clip = full
			? { x: 0, y: 0, width: content.width, height: Math.min(content.height, 8000) }
			: { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
		const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full, clip: { ...clip, scale: 1 / ratio } });
		if (this.size) {
			await this.resize(this.size); // the capture undid it
		}
		return [{ type: 'image', data, mimeType: 'image/png' }];
	}

	/**
	 * Asking for a part of the page, or for more than the view, makes the browser forget the size. So this takes the
	 * view as it is, shrunk to fit the tab, and for the whole page scrolls through it.
	 * @param {boolean} [full]
	 */
	async screenshotResized(full) {
		const page = await this.evaluate('({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY, total: document.documentElement.scrollHeight })');
		const count = full ? Math.min(Math.ceil(page.total / page.height), 6) : 1;
		const parts = [];
		for (let i = 0; i < count; i++) {
			if (full) {
				await this.evaluate(`scrollTo({ left: 0, top: ${i * page.height}, behavior: 'instant' })`);
				await sleep(250);
				parts.push(`From y=${await this.evaluate('Math.round(scrollY)')}:`);
			}
			const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
			const large = await this.evaluate(`(${enlarge})(${JSON.stringify(data)}, ${page.width}, ${page.height})`);
			parts.push({ type: 'image', data: large, mimeType: 'image/png' });
		}
		if (full) {
			await this.evaluate(`scrollTo({ left: ${page.x}, top: ${page.y}, behavior: 'instant' })`);
			if (count * page.height < page.total) {
				parts.push(`The page goes on to y=${page.total}.`);
			}
		}
		parts.push('AsadCode shrinks a page that is larger than its tab, so small text may look soft. That is not a fault of the page.');
		return parts;
	}
}

/**
 * Runs in the page: enlarges a picture to the size of the page, so its pixels match clicks.
 * @param {string} data @param {number} width @param {number} height
 */
async function enlarge(data, width, height) {
	const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(data), letter => letter.charCodeAt(0))], { type: 'image/png' }));
	const canvas = new OffscreenCanvas(width, height);
	const context = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
	context.imageSmoothingQuality = 'high';
	context.drawImage(picture, 0, 0, width, height);
	const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
	let text = '';
	for (let i = 0; i < bytes.length; i += 32768) {
		text += String.fromCharCode(...bytes.subarray(i, i + 32768));
	}
	return btoa(text);
}

/** Turns an accessibility tree into indented lines. @param {any[]} nodes @param {string[]} lines */
function describe(nodes, lines) {
	const byId = new Map(nodes.map(node => [node.nodeId, node]));
	/** @param {any} node @param {number} depth @param {string} above name of the element around it */
	const visit = (node, depth, above) => {
		const role = node.role?.value ?? '';
		const name = String(node.name?.value ?? '').replace(/\s+/g, ' ').trim();
		const repeated = role === 'StaticText' && (!name || above.includes(name));
		const shown = !node.ignored && !PLAIN.has(role) && !repeated && role !== 'RootWebArea';
		if (shown) {
			/** @type {string[]} */
			const states = [];
			for (const { name: property, value } of node.properties ?? []) {
				if (['checked', 'selected', 'expanded', 'pressed', 'disabled', 'required', 'invalid', 'focused'].includes(property) && value.value !== undefined
					&& (['checked', 'expanded', 'pressed'].includes(property) || ![false, 'false'].includes(value.value))) {
					states.push([true, 'true'].includes(value.value) ? property : `${property}=${value.value}`);
				}
			}
			const value = node.value?.value;
			lines.push(`${'  '.repeat(depth)}${role === 'StaticText' ? 'text' : role}${name ? ` "${name.slice(0, 300)}"` : ''} [e${node.backendDOMNodeId}]`
				+ (value !== undefined && value !== '' ? ` value="${String(value).slice(0, 300)}"` : '') + (states.length ? ` (${states.join(', ')})` : ''));
		}
		for (const id of node.childIds ?? []) {
			const child = byId.get(id);
			if (child) {
				visit(child, shown ? depth + 1 : depth, shown ? name : above);
			}
		}
	};
	nodes.filter(node => !node.parentId || !byId.has(node.parentId)).forEach(node => visit(node, 0, ''));
}

class WebTools {
	constructor() {
		this.tools = TOOLS;
		/** Newest last. @type {Page[]} */
		this.pages = [];
		/** @type {any} */
		this.newest = undefined;
		this.listeners = [
			window.onDidOpenBrowserTab((/** @type {any} */ tab) => {
				this.newest = tab;
			}),
			window.onDidCloseBrowserTab((/** @type {any} */ tab) => {
				this.pages = this.pages.filter(page => page.tab !== tab);
			})
		];
	}

	/** @param {string} name @param {any} args */
	async call(name, args) {
		if (name === 'browser_open') {
			return this.open(args.url);
		}
		const page = this.pages.at(-1);
		if (!page) {
			throw new Error('No page is open. Use browser_open first.');
		}
		await page.connect();
		const acts = !this.tools.find(tool => tool.name === name)?.annotations.readOnlyHint && name !== 'browser_close_tab';
		if (!acts) {
			return this.act(page, name, args);
		}
		await page.catchDownloads(true);
		try {
			return await this.act(page, name, args);
		} finally {
			await page.catchDownloads(false).catch(() => { }); // the page may have closed itself
		}
	}

	async newTab() {
		return this.add(await window.openBrowserTab('about:blank', { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }));
	}

	/** @param {any} tab */
	add(tab) {
		const page = new Page(tab);
		this.pages.push(page);
		return page;
	}

	/** @param {Page} page */
	async closeTab(page) {
		this.pages = this.pages.filter(other => other !== page);
		await page.tab.close();
	}

	/** @param {string} url */
	async open(url) {
		if (!/^https?:\/\//i.test(url)) {
			throw new Error('Only http and https addresses can be opened.');
		}
		const page = this.pages.at(-1) ?? await this.newTab();
		await this.navigate(page, url);
		return this.report(page, await page.snapshot());
	}

	/** @param {Page} page @param {string} url */
	async navigate(page, url) {
		await page.connect();
		const loads = page.loads;
		const { errorText } = await page.send('Page.navigate', { url });
		if (errorText) {
			await this.closeTab(page); // it would keep showing the error, and ignore clicks
			throw new Error(`${url} did not open: ${errorText}. Is the server running?`);
		}
		for (let i = 0; i < 300 && page.loads === loads; i++) {
			await sleep(100);
		}
		await page.settle();
	}

	/** Adds what happened on the side: dialogs, new tabs and errors. @param {Page} page @param {string} text */
	report(page, text) {
		const notes = page.dialogs.splice(0);
		if (page.errors) {
			notes.push(`${page.errors} new error${page.errors > 1 ? 's' : ''} in the console: see browser_console.`);
			page.errors = 0;
		}
		return [text, ...notes].join('\n');
	}

	/** @param {Page} page @param {string} name @param {any} args @returns {Promise<any>} */
	async act(page, name, args) {
		const before = this.newest;
		page.wantsTab = undefined;
		/** @param {string} text */
		const done = async text => {
			await page.settle();
			page.dialogs.push(...await page.finishDownloads());
			const url = page.wantsTab;
			if (!url) {
				return this.report(page, text);
			}
			// Follow it, as a person would.
			const report = this.report(page, text);
			for (let i = 0; i < 10 && this.newest === before; i++) {
				await sleep(100);
			}
			if (this.newest !== before) {
				const opened = this.add(this.newest);
				await opened.connect();
				await opened.settle();
			} else {
				// AsadCode blocks some that weren't opened with the real mouse.
				await this.navigate(await this.newTab(), url);
			}
			return `${report}\nIt opened a new tab, ${url}. The tools now act on that one. browser_close_tab returns to the page before.`;
		};
		switch (name) {
			case 'browser_snapshot':
				return this.report(page, await page.snapshot());
			case 'browser_screenshot':
				return page.screenshot(args.full_page);
			case 'browser_click': {
				const point = args.ref ? await page.locate(args.ref) : args;
				if (typeof point.x !== 'number' || typeof point.y !== 'number') {
					throw new Error('Give a ref, or both x and y.');
				}
				if (point.covered) {
					throw new Error(`${args.ref} can't be clicked: ${point.covered} is on top of it.`);
				}
				page.dialog = args.dialog ?? 'dismiss';
				const button = args.button ?? 'left';
				await page.mouse('mouseMoved', point.x, point.y);
				for (let clickCount = 1; clickCount <= (args.double ? 2 : 1); clickCount++) {
					await page.mouse('mousePressed', point.x, point.y, { button, clickCount });
					await page.mouse('mouseReleased', point.x, point.y, { button, clickCount });
				}
				const text = await done(`Clicked${point.disabled ? ', but the element is disabled' : ''}.`);
				page.dialog = 'dismiss';
				return text;
			}
			case 'browser_hover': {
				const { x, y } = await page.locate(args.ref);
				await page.mouse('mouseMoved', x, y);
				return done('Hovering.');
			}
			case 'browser_drag': {
				const { from_x: x1, from_y: y1, to_x: x2, to_y: y2 } = args;
				await page.mouse('mouseMoved', x1, y1);
				await page.mouse('mousePressed', x1, y1, { button: 'left', clickCount: 1 });
				for (let step = 1; step <= 10; step++) {
					await page.mouse('mouseMoved', x1 + (x2 - x1) * step / 10, y1 + (y2 - y1) * step / 10, { button: 'left', buttons: 1 });
					await sleep(15);
				}
				await page.mouse('mouseReleased', x2, y2, { button: 'left', clickCount: 1 });
				return done('Dragged.');
			}
			case 'browser_type': {
				await page.locate(args.ref);
				await page.onElement(args.ref, /** @this {any} */ function () {
					const element = this.nodeType === 1 ? this : this.parentElement;
					element.focus();
					const field = element.ownerDocument.activeElement;
					if (field.matches(':disabled') || field.readOnly) { throw new Error('This field is disabled or read-only.'); }
					if (field.select) { field.select(); }
					else if (field.isContentEditable) { element.ownerDocument.getSelection().selectAllChildren(field); }
					else { throw new Error('This is not a text field.'); }
				});
				await (args.text ? page.send('Input.insertText', { text: args.text }) : page.press('Delete'));
				if (args.submit) {
					await page.press('Enter');
				}
				return done('Typed.');
			}
			case 'browser_key':
				await page.press(args.key);
				return done(`Pressed ${args.key}.`);
			case 'browser_select': {
				const chosen = await page.onElement(args.ref, /** @this {any} */ function (/** @type {string} */ wanted) {
					const list = this.closest?.('select');
					if (!list) { throw new Error('This is not a <select> list. Click it and choose from a new snapshot.'); }
					const options = [...list.options];
					const option = options.find(o => o.text.trim() === wanted || o.value === wanted);
					if (!option) { throw new Error(`No such option. There is: ${options.map(o => o.text.trim()).join(', ')}`); }
					option.selected = true;
					list.dispatchEvent(new Event('input', { bubbles: true }));
					list.dispatchEvent(new Event('change', { bubbles: true }));
					return option.text.trim();
				}, args.option);
				return done(`Chose "${chosen}".`);
			}
			case 'browser_upload': {
				for (const file of args.files) {
					if (!path.isAbsolute(file) || !fs.existsSync(file)) {
						throw new Error(`${file} is not the absolute path of a file.`);
					}
				}
				// Most sites hide the input behind a button, so press that and answer the file chooser.
				const { x, y } = await page.locate(args.ref);
				const chooser = new Promise(resolve => {
					const listener = page.session.onDidReceiveMessage((/** @type {any} */ message) => {
						if (message.method === 'Page.fileChooserOpened') {
							listener.dispose();
							resolve(message.params.backendNodeId);
						}
					});
					setTimeout(() => { listener.dispose(); resolve(undefined); }, 5000);
				});
				await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
				try {
					await page.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 });
					await page.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
					const backendNodeId = await chooser;
					if (!backendNodeId) {
						throw new Error('Clicking it did not open a file chooser.');
					}
					await page.send('DOM.setFileInputFiles', { files: args.files, backendNodeId });
				} finally {
					await page.send('Page.setInterceptFileChooserDialog', { enabled: false });
				}
				return done(`Chose ${args.files.length} file${args.files.length === 1 ? '' : 's'}.`);
			}
			case 'browser_wait': {
				const end = Date.now() + Math.min(args.seconds ?? 15, 120) * 1000;
				const check = `document.body.innerText.toLowerCase().includes(${JSON.stringify(args.text.toLowerCase())})`;
				do {
					// A page that is still loading can't be asked yet.
					if (await page.evaluate(check).catch(() => undefined) === !args.gone) {
						return this.report(page, args.gone ? 'It is gone.' : 'It is there.');
					}
					await sleep(250);
				} while (Date.now() < end);
				throw new Error(`"${args.text}" ${args.gone ? 'is still there' : 'did not appear'}.`);
			}
			case 'browser_close_tab':
				await this.closeTab(page);
				return this.pages.length ? `Closed. Back on ${this.pages.at(-1)?.tab.url}.` : 'Closed.';
			case 'browser_console':
				page.errors = 0;
				return page.log.splice(0).join('\n') || 'Nothing new.';
			case 'browser_eval': {
				const value = await page.evaluate(args.expression);
				return (typeof value === 'string' ? value : JSON.stringify(value, null, 1) ?? 'undefined').slice(0, 30_000);
			}
			case 'browser_resize':
				await page.resize(args.width && args.height ? { width: args.width, height: args.height, mobile: !!args.mobile } : { width: 0, height: 0, mobile: false });
				return done('Resized.');
		}
	}

	dispose() {
		this.listeners.forEach(listener => listener.dispose());
		this.pages.forEach(page => page.session?.close());
	}
}

module.exports = { WebTools };
