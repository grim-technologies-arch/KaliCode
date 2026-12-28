---
name: re-toolkit
description: Master reverse engineering toolkit and decision flow for KaliCode. Use for any static or dynamic binary analysis, disassembly/decompilation, unpacking, patching, emulation, .NET decompilation, anti-debug bypass, symbolic execution, or "which RE tool do I use". Maps every RE tool (Zword, Ghidra 12, x64dbg, dnSpyEx, ILSpy, de4dot-cex, Cutter/rizin/radare2, ImHex, PE-bear, Detect It Easy, Scylla, ScyllaHide, HyperDbg, TitanHide, PE-sieve, PEStudio, API Monitor, Procmon, capa, YARA, RetDec, Frida, Unicorn, Qiling, Speakeasy, angr, Triton, QEMU, Bochs, Python RE libs) and the order to use them.
---

# Reverse Engineering Toolkit — KaliCode

Everything is checked and installed by `C:\Users\27KM\KaliCode\engine\re\bootstrap.ps1`
(`-Check` to report, `-Only <ids>` for a subset). If a tool below is missing, run the
bootstrap instead of asking the operator. `scoop` shims live in
`%USERPROFILE%\scoop\shims`; standalone tools live in `%USERPROFILE%\re-tools`.
Python is `python312` (the `python` alias is a Store stub on this bench).

## Tool map

| Job | Tool | Invoke |
|---|---|---|
| Fast static analysis, decompile, xrefs, strings, containers, emulation | Zword | `zword` CLI (`zword decompile --text app.exe -n main`) or the `zword-mcp` MCP tools — see the `zword` skill |
| Disassembler + decompiler (native) | Ghidra 12 | `ghidraRun.bat` (needs `temurin25-jdk`), `analyzeHeadless` for scripts |
| Interactive debugger (user-mode) | x64dbg | `x64dbg.exe` (x32dbg for 32-bit) |
| Anti-anti-debug plugins | ScyllaHide | copy `%USERPROFILE%\re-tools\ScyllaHide\x64dbg\*` into x64dbg `release\x64\plugins` |
| Hypervisor debugger (VT-x, stealth) | HyperDbg | `%USERPROFILE%\re-tools\HyperDbg\` (`hyperdbg-cli`) |
| Kernel anti-anti-debug driver | TitanHide | `%USERPROFILE%\re-tools\TitanHide\` (driver install needs admin) |
| Import reconstruction / dump fix | Scylla | `%USERPROFILE%\re-tools\Scylla\Scylla_x64.exe` |
| Static CLI disasm | radare2 / rizin | `r2 -A`, `rz-bin -I`, `rz-bin -zz`, `rz-asm` |
| GUI for rizin | Cutter | `cutter.exe` |
| .NET decompiler | dnSpyEx, ILSpy | `dnspy`, `ilspycmd` |
| .NET deobfuscator (ConfuserEx etc.) | de4dot-cex | `%USERPROFILE%\re-tools\de4dot-cex\de4dot-x64.exe` |
| Dump injected modules / unpacked PE from memory | PE-sieve | `%USERPROFILE%\re-tools\pe-sieve\pe-sieve.exe /pid N /dmode 3` |
| Hex editor | ImHex, CFF Explorer | `imhex`, `%USERPROFILE%\re-tools\CFFExplorer\CFF_Explorer\CFF_Explorer.exe` |
| Packer / compiler fingerprint | Detect It Easy | `die.exe`, `diec.exe` |
| PE structure editing | PE-bear | `pe-bear.exe` |
| PE triage + strings + indicators | PEStudio | `%USERPROFILE%\re-tools\PEStudio\pestudio\pestudio.exe` |
| API call tracing | API Monitor v2r13 | `%USERPROFILE%\re-tools\APIMonitor\API Monitor (rohitab.com)\apimonitor-x64.exe` |
| OS tracing | Sysinternals, System Informer | `procmon`, `procexp`, `systeminformer` |
| Decompiler (LLVM IR, multi-arch) | RetDec | `retdec-decompiler` |
| Capability detection | capa | `capa` (`python312 -m capa`) |
| Pattern scanning | YARA / YARA-X | `yara`, `yr` |
| Unpack UPX | UPX | `upx -d` |
| Network capture | Wireshark | `wireshark` |
| Memory scanning / hacking | Cheat Engine | `cheat-engine` |
| Dynamic instrumentation | Frida | `frida`, `frida-trace` |
| CPU emulation | Unicorn + Qiling + Speakeasy | `python312 -c "import unicorn"`; `python312 -m speakeasy -t sample.exe` |
| Full-system emulation | QEMU, Bochs | `qemu-system-x86_64`, `bochs` |
| Symbolic execution | angr, Triton, miasm | `python312 -c "import angr, triton, miasm"` |
| Disassembly / assembly libs | capstone, keystone | `python312 -c "import capstone, keystone"` |
| PE / ELF / .NET parsing | pefile, lief, pyelftools, dnfile | python312 |
| ROP gadget search | ROPgadget, ropper | `ROPgadget`, `ropper` |

## Python RE stack (python312)

`capstone`, `keystone-engine`, `unicorn`, `lief`, `pefile`, `pyelftools`, `dnfile`,
`yara-python`, `ropper`, `ROPgadget`, `pwntools`, `frida-tools`, `flare-capa`,
`vivisect`, `miasm`, `triton-library`, `speakeasy-emulator`, `qiling`, `angr`,
`pypykatz`, `minidump`, `androguard`.

## Decision flow

1. **Fingerprint first** — DIE + PE-bear + `file` / `rz-bin -I` + `zword inspect_artifact`.
   Check packer, .NET, architecture, imports, sections, entropy.
2. **Static read-only, Zword first** — `decompile`, `find_string`, `xrefs`, `callers`,
   `callees`, `search_constants`, `instructions_at`, `emulate_function`. Use the `zword`
   skill for the full map. Fall back to Ghidra (`ghidraRun.bat`) or `r2 -A` for depth.
3. **Static .NET** — dnSpyEx; edit + save module directly. Check obfuscation (ConfuserEx,
   Agile.NET, SmartAssembly) and run de4dot-cex first if needed.
4. **Dynamic native** — x64dbg with ScyllaHide profile loaded on every debug session;
   break on entry, memory breakpoints on strings/APIs. Dump with Scylla -> fix IAT -> rebase.
5. **Anti-debug / anti-VM** — ScyllaHide first; if kernel-level checks, HyperDbg or
   TitanHide. Look for PEB.BeingDebugged, NtQueryInformationProcess, timing checks,
   hardware-breakpoint checks, TLS callbacks, exception-based checks.
6. **Emulation instead of running** — Zword `emulate_function`, Speakeasy for API-level
   emulation, Qiling for rootfs-based emulation, Unicorn for isolated code stubs,
   angr/Triton when you need symbolic paths or concolic solving.
7. **Patching** — x64dbg in-memory patch for test, then file patch; for .NET edit IL in
   dnSpyEx and save. Verify checksums / self-integrity checks if the target has them.
8. **Tracing** — API Monitor for Win32 call args/returns; Procmon for file/registry/network;
   Wireshark / `frida-trace -f app.exe -i "recv*"` for runtime hooks.
9. **Report** — hashes, strings, imports, findings, patches, evidence per claim.

## Environment notes

- No admin rights in a normal shell; scoop installs are per-user. HyperDbg / kernel drivers
  need test signing + reboot to fully run.
- `python` resolves to the Windows Store stub; always use `python312`.
- Ghidra uses JDK 25 (`temurin25-jdk`).
- A new terminal is needed for PATH refresh, or prepend `$env:USERPROFILE\scoop\shims`.
- Windows paths with spaces (API Monitor) need quoting in PowerShell.
