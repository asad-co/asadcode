# AsadCode

A personal code editor built from the VS Code source, for Windows and Ubuntu.

- **No updates.** There is no update server configured and `update.mode` is `none`. Extensions don't update on their own either.
- **No Copilot.** The Copilot extension and agent code are removed, and the built-in chat is hidden.
- **Claude on the right.** The official Claude Code extension opens in the right side bar.

## Install

Get the files from [Releases](https://github.com/asad-co/asadcode/releases/latest).

**Windows:** run `AsadCodeUserSetup-x64-….exe`. It isn't code-signed, so SmartScreen warns: choose *More info*, then *Run anyway*.

**Ubuntu:**

```sh
sudo apt install ./asadcode_*_amd64.deb
```

Both also come as a portable archive (`.zip`, `.tar.gz`). Start it from a terminal with `asadcode .`

On first launch AsadCode downloads Claude Code from [Open VSX](https://open-vsx.org/extension/Anthropic/claude-code), so you need to be online. It isn't bundled because its license doesn't allow redistribution. Sign in from the panel. If you close it, run **AsadCode: Open Claude in Right Side Bar** from the command palette.

## Good to know

- Extensions come from Open VSX, not Microsoft's marketplace. A few Microsoft-only ones (Pylance, C/C++, Remote - SSH) aren't there.
- No updates also means no security fixes until you build a newer version.
- Remote windows (SSH, WSL) and tunnels aren't supported: they need a matching server build, which this repo doesn't make.

## Change it

| To change | Edit |
| --- | --- |
| Name, IDs, folders | `product.overrides.json` |
| Default settings | `overlay/patches/user/asadcode-defaults.patch` |
| Claude setup | `overlay/src/stable/extensions/asadcode-claude/` |
| Icons | `tools/make_icons.py`, then run it |
| VS Code version | `versions.env` |

Then raise `RELEASE_VERSION` in `versions.env`, push, and run the build:

```sh
gh workflow run build.yml
```

It compiles on GitHub's machines and publishes a release. `scripts/assemble.sh` shows how the pieces go together.

## Credits

Built with [VSCodium](https://github.com/VSCodium/vscodium)'s scripts and patches from [Code - OSS](https://github.com/microsoft/vscode), both MIT licensed. Not affiliated with Microsoft, VSCodium or Anthropic.
