---
name: re-toolchain-setup
description: Check and install Reverse Engineering tools automatically on Windows. Use when any RE tool or library is missing (Zword, Detect It Easy, Ghidra, x64dbg, dnSpyEx, Cutter, rizin, radare2, ImHex, PE-bear, UPX, YARA, capa, Frida, Python RE stack, Scylla, ScyllaHide, PE-sieve, HyperDbg). Runs the KaliCode bootstrap script, covers scoop buckets, pip packages, GitHub release fallbacks and PATH troubleshooting.
---

# RE Toolchain Check and Auto-Install

When a reversing task needs a tool that is not on PATH, install it yourself — do not
ask the operator to do it. KaliCode ships an idempotent bootstrap script:

```powershell
$boot = "C:\Users\27KM\KaliCode\engine\re\bootstrap.ps1"

# report only: [ok] / [--] per tool, no installs
powershell -NoProfile -ExecutionPolicy Bypass -File $boot -Check

# check and install everything missing (best effort, keeps going on failure)
powershell -NoProfile -ExecutionPolicy Bypass -File $boot

# install only what you need
powershell -NoProfile -ExecutionPolicy Bypass -File $boot -Only zword,detect-it-easy,ghidra
powershell -NoProfile -ExecutionPolicy Bypass -File $boot -Only pip
```

Valid ids: `zword`, `python312`, `detect-it-easy`, `ghidra`, `temurin25-jdk`,
`x64dbg`, `dnspyex`, `ilspy`, `cutter`, `radare2`, `rizin`, `imhex`, `pe-bear`,
`upx`, `yara`, `yara-x`, `llvm`, `7zip`, `retdec`, `sysinternals`, `systeminformer`,
`qemu`, `bochs`, `cheat-engine`, `wireshark`, `pe-sieve`, `scylla`, `scyllahide`,
`de4dot-cex`, `titanhide`, `hyperdbg`, `pip`, plus manual items (`pestudio`,
`apimonitor`, `cffexplorer`).

After install, refresh the shell PATH:
`$env:PATH = "$env:USERPROFILE\scoop\shims;$env:PATH"` and re-check with
`Get-Command <tool>`.

## Manual commands (same as the script)

- Scoop itself: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned -Force; irm https://get.scoop.sh | iex`
- Buckets: `scoop bucket add main; scoop bucket add extras; scoop bucket add versions; scoop bucket add java`
- Packages: `scoop install zword detect-it-easy ghidra temurin25-jdk x64dbg dnspyex ilspy cutter rizin radare2 imhex pe-bear upx yara yara-x llvm 7zip retdec sysinternals systeminformer qemu bochs cheat-engine wireshark`
- `python312`: `scoop install versions/python312` (the Microsoft Store `python` alias is a
  stub; always call `python312`).
- Python RE stack:
  `python312 -m pip install --upgrade capstone keystone-engine unicorn lief pefile pyelftools dnfile yara-python ropper ROPgadget pwntools frida-tools flare-capa vivisect miasm triton-library speakeasy-emulator qiling angr pypykatz minidump androguard`
- Zword direct (official release zip, when scoop fails or is absent):
  download `https://github.com/sai2fast/zword/releases/download/v0.2.6/zword-v0.2.6-x86_64-pc-windows-msvc.zip`,
  extract to `%LOCALAPPDATA%\Programs\zword\0.2.6`, add that folder to the user PATH,
  verify `zword --version` and `zword-mcp --version`.
- Zword MCP registration: `zword-mcp setup --print` (dry run), `zword-mcp setup`.
  Store/import root used on this bench: `C:\Users\27KM\zword\store`,
  `C:\Users\27KM\zword\samples`.
- Standalone tools (GitHub releases extracted under `%USERPROFILE%\re-tools\`):
  `hasherezade/pe-sieve`, `x64dbg/ScyllaHide`, `NtQuery/Scylla`, `ViRb3/de4dot-cex`,
  `mrexodia/TitanHide`, `HyperDbg/HyperDbg`. The bootstrap script downloads the latest
  release zip for each when its folder is missing.
- Manual-only (no clean installer automation): PEStudio (winitor.com), API Monitor
  (rohitab.com), CFF Explorer (explorer-suite.com) — place under `%USERPROFILE%\re-tools\`.

## Troubleshooting

- **`scoop` not found**: open a new shell after install, or run
  `& "$env:USERPROFILE\scoop\shims\scoop.ps1" install ...`.
- **Tool installed but not found**: scoop shims only update PATH for new processes; prepend
  `%USERPROFILE%\scoop\shims` to `$env:PATH` in the current shell.
- **`python` opens Microsoft Store**: use `python312` everywhere.
- **`ghidraRun` fails**: install `temurin25-jdk` (java on PATH).
- **Zword store refused**: its store directory must be private under a trusted parent
  (e.g. `%LOCALAPPDATA%\zword\store` or `C:\Users\<you>\zword\store`); do not use a drive
  root or shared folder.
- **No admin rights**: scoop/pip/zips are per-user; HyperDbg/TitanHide kernel components
  need admin + test signing — the user-mode workflow works without them.
- **Network blocked**: the engine lane/WARP proxy sits in front of model calls only; for
  installs use the normal machine network (or `scoop` configured proxy).
