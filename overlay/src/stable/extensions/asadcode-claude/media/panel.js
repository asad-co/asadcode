// @ts-nocheck
'use strict';

(() => {
	const vscode = acquireVsCodeApi();
	const isMac = navigator.platform.startsWith('Mac');
	const isWindows = navigator.platform.startsWith('Win');
	const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
	const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

	function theme() {
		const colors = {
			background: css('--vscode-sideBar-background'),
			foreground: css('--vscode-terminal-foreground') ?? css('--vscode-foreground'),
			cursor: css('--vscode-terminalCursor-foreground') ?? css('--vscode-foreground'),
			selectionBackground: css('--vscode-terminal-selectionBackground')
		};
		for (const name of ansi) {
			const title = name[0].toUpperCase() + name.slice(1);
			colors[name] = css(`--vscode-terminal-ansi${title}`);
			colors[`bright${title}`] = css(`--vscode-terminal-ansiBright${title}`);
		}
		return colors;
	}

	const term = new Terminal({
		fontFamily: css('--vscode-editor-font-family') ?? 'monospace',
		fontSize: parseInt(css('--vscode-editor-font-size') ?? '13', 10) - 1,
		theme: theme(),
		scrollback: 5000,
		linkHandler: { activate: (_event, url) => vscode.postMessage({ type: 'open', url }) }
	});
	const fit = new FitAddon.FitAddon();
	const container = document.getElementById('terminal');
	const message = document.getElementById('message');
	term.loadAddon(fit);
	term.open(container);

	// Handle a key here and keep both xterm and the workbench from acting on it too.
	const take = (event, action) => {
		event.preventDefault();
		event.stopPropagation();
		if (event.type === 'keydown') {
			action();
		}
		return false;
	};

	term.attachCustomKeyEventHandler(event => {
		const key = event.key.toLowerCase();
		const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
		if (key === 'enter' && event.shiftKey) {
			return take(event, () => vscode.postMessage({ type: 'input', data: '\x1b\r' }));
		}
		if (isMac) {
			return true;
		}
		// Ctrl+V stays with Claude on Linux, where it pastes images.
		if (key === 'v' && ctrl && (event.shiftKey || isWindows)) {
			return take(event, () => vscode.postMessage({ type: 'paste' }));
		}
		if (key === 'c' && ctrl && (event.shiftKey || term.hasSelection())) {
			return take(event, () => {
				vscode.postMessage({ type: 'copy', text: term.getSelection() });
				term.clearSelection();
			});
		}
		return true;
	});

	term.onData(data => vscode.postMessage({ type: 'input', data }));
	term.onResize(({ cols, rows }) => vscode.postMessage({ type: 'resize', cols, rows }));

	const refit = () => {
		if (container.clientWidth > 0 && container.clientHeight > 0) {
			fit.fit();
		}
	};
	new ResizeObserver(refit).observe(container);
	new MutationObserver(() => { term.options.theme = theme(); })
		.observe(document.body, { attributes: true, attributeFilter: ['class'] });
	window.addEventListener('focus', () => term.focus());

	window.addEventListener('message', ({ data }) => {
		switch (data.type) {
			case 'output': return term.write(data.data);
			case 'paste': return term.paste(data.text);
			case 'focus': return term.focus();
			case 'reset':
				message.hidden = true;
				container.hidden = false;
				term.reset();
				return refit();
			case 'message':
				container.hidden = true;
				message.hidden = false;
				message.textContent = data.text;
				return;
		}
	});

	refit();
	vscode.postMessage({ type: 'ready', cols: term.cols, rows: term.rows });
})();
