# AsadCode

A personal code editor built from the VS Code source, for Windows and Ubuntu.

- **No updates.** There is no update server configured and `update.mode` is `none`. Extensions don't update on their own either.
- **No Copilot.** The Copilot extension and agent code are removed, and the built-in chat is hidden.
- **Claude on the right.** It runs the Claude Code you already have, in the right side bar.
- **Commit messages.** The sparkle button in the commit message box writes one for the staged changes, in the style of your own recent commits.
- **App testing.** Claude can open, click through and look at your web apps and Windows desktop apps.

## Install

Get the files from [Releases](https://github.com/asad-co/asadcode/releases/latest).

**Windows:** run `AsadCodeUserSetup-x64-….exe`. It isn't code-signed, so SmartScreen warns: choose *More info*, then *Run anyway*.

**Ubuntu:**

```sh
sudo apt install ./asadcode_*_amd64.deb
```

Both also come as a portable archive (`.zip`, `.tar.gz`). Start it from a terminal with `asadcode .`

### Claude

At startup AsadCode uses the first of these it finds:

1. The Claude Code extension, if you've installed it in AsadCode.
2. The `claude` command on this machine. It runs in the right side bar and nothing is downloaded.
3. If there is neither, it installs the extension from [Open VSX](https://open-vsx.org/extension/Anthropic/claude-code) (about 180 MB). It isn't bundled because its license doesn't allow redistribution.

If you close the panel, run **AsadCode: Open Claude in Right Side Bar** from the command palette. If you prefer the extension's graphical panel to the command, install *Claude Code* from the Extensions view and restart.

### Commit messages

Stage your changes and press the sparkle button in the message box. Anything you already typed there is used as a draft. The staged diff goes to Claude through your `claude` command, except for the contents of files that usually hold secrets (`.env`, keys, credentials) and lock files: only their names are sent. Change the model with `asadcode.commitMessage.model`.

### App testing

The Claude in the side bar gets these tools by itself. Just ask it, for example, "start the site and test the sign-up form".

- **Web:** pages open in an AsadCode tab, so you can watch. Claude can click, type, upload files, take screenshots, change the page size and read console errors and failed requests. Files it downloads go to `asadcode-downloads` in the system's temp folder.
- **Windows desktop apps** (WPF, WinForms, Win32): Claude can start an app or attach to a running one, read its windows, press buttons, type and take screenshots. It can only touch the app it last started or attached to. A browser that the app opens counts as a separate app.

Claude asks before it uses a tool, unless you tell it not to. They need the `claude` command (case 2 above), not the extension. Turn them off with `asadcode.testingTools.enabled`.

## Good to know

- Extensions come from Open VSX, not Microsoft's marketplace. A few Microsoft-only ones (Pylance, C/C++, Remote - SSH) aren't there.
- No updates also means no security fixes until you build a newer version.
- Remote windows (SSH, WSL) and tunnels aren't supported: they need a matching server build, which this repo doesn't make.

## Change it

| To change | Edit |
| --- | --- |
| Name, IDs, folders | `product.overrides.json` |
| Default settings | `overlay/patches/user/asadcode-defaults.patch` |
| Claude panel, commit messages, testing tools | `overlay/src/stable/extensions/asadcode-claude/` |
| Taskbar menu | `overlay/patches/user/asadcode-taskbar.patch` |
| Icons | `tools/make_icons.py`, then run it |
| VS Code version | `versions.env` |

Then raise `RELEASE_VERSION` in `versions.env`, push, and run the build:

```sh
gh workflow run build.yml
```

It compiles on GitHub's machines, tests the installers on Windows and Ubuntu, and publishes a release. To try only a change to the Claude setup, `gh workflow run smoke.yml` tests it in the latest release in a few minutes. `scripts/assemble.sh` shows how the pieces go together.

## Credits

Built with [VSCodium](https://github.com/VSCodium/vscodium)'s scripts and patches from [Code - OSS](https://github.com/microsoft/vscode), both MIT licensed. Not affiliated with Microsoft, VSCodium or Anthropic.
