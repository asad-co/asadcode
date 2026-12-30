// @ts-check
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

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

/**
 * npm's Windows launcher is a batch file, which only cmd.exe can run.
 * @param {string} claude @param {string[]} args none may contain a double quote or a percent sign
 * @returns {{ file: string, args: string[], commandLine: string | string[], verbatim: boolean }}
 */
function launcher(claude, args) {
	if (!claude.toLowerCase().endsWith('.cmd')) {
		return { file: claude, args, commandLine: args, verbatim: false };
	}
	const line = `"${[claude, ...args].map(arg => `"${arg}"`).join(' ')}"`;
	return {
		file: process.env.ComSpec ?? 'cmd.exe',
		args: ['/d', '/s', '/c', line],
		commandLine: `/d /s /c ${line}`,
		verbatim: true
	};
}

module.exports = { environment, findClaude, launcher };
