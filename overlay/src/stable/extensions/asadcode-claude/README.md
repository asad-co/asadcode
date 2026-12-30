# Claude for AsadCode

Shows Claude Code on the right. It uses the Claude Code extension or the `claude` command if you already have either, and installs the extension from Open VSX only if you have neither.

`commit.js` writes commit messages. `tools/` is a local MCP server that lets Claude test web apps in an AsadCode tab, and Windows apps through UI Automation (`desktop.cs`, compiled by Windows PowerShell when first used).

`media/xterm` is [xterm.js](https://github.com/xtermjs/xterm.js) 5.5.0 with its fit addon 0.10.0 (MIT).
