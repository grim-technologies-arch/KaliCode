---
name: dynamic-debugging
description: Dynamic binary debugging and crash triage on Windows with x64dbg, ScyllaHide, API Monitor, Procmon, Frida, HyperDbg and TitanHide. Use for anti-debug checks and bypasses, breakpoint strategy, trace logging, live memory/string hunting, exception and crash triage, and runtime unpacking.
---

# Dynamic Debugging and Crash Triage

## Toolchain

x64dbg / x32dbg, ScyllaHide (+ TitanHide kernel companion), HyperDbg (hypervisor-level),
Scylla (IAT rebuild), Detect It Easy, PE-bear, API Monitor, Procmon, Frida, PE-sieve.

Check `Get-Command x64dbg`; if missing run
`C:\Users\27KM\KaliCode\engine\re\bootstrap.ps1 -Only x64dbg,scylla,scyllahide`.

## Session setup (x64dbg)

- Options > Preferences: hide the startup dialog, raise event-log verbosity.
- Options > Events: drop entry breakpoint spam, keep DLL load notices for the target.
- Plugins > ScyllaHide: pick a profile (VMProtect/Themida/generic) and keep it loaded on
  every session. Copy the plugin DLLs from `%USERPROFILE%\re-tools\ScyllaHide\x64dbg\*`
  into `<x64dbg>\release\x64\plugins` if the Plugins menu is empty.
- Trace: `Trace > Trace into` (`Ctrl+Alt+F7`) with `Log text` / `Log file` set — a
  greppable call log beats manual stepping for large routines.
- Hardware breakpoints (`Ctrl+Alt+B`) write debug registers, never memory: they survive
  `VirtualProtect` checks and self-CRC. Software breakpoints (`F2`, `0xCC`) are
  detectable and invisible to a CRC computed after the write.
- Memory breakpoints (guard pages) on a pass/fail string catch the first read.
- Command bar: `bp <addr>`, `bp <module>.<api>`, `bpcnd`, `bc`, `r`, `dump`, `follow`,
  `s`, `run`, `StepInto`/`StepOver`, `trace`, `log`.

## Anti-debug checks and bypasses

| check | where | bypass |
|---|---|---|
| `IsDebuggerPresent` | kernel32 -> PEB `BeingDebugged` | patch return / clear `PEB+2`, or ScyllaHide |
| `CheckRemoteDebuggerPresent` | `NtQueryInformationProcess(ProcessDebugPort)` | ScyllaHide hook, return port 0 |
| `NtQueryInformationProcess` | `ProcessDebugFlags` (0x1F -> 1), `ProcessDebugObjectHandle` (0x1E -> null/STATUS_PORT_NOT_SET) | ScyllaHide, or patch the call result |
| `NtSetInformationThread` | `ThreadHideFromDebugger` | ScyllaHide; or NOP the call |
| `NtQuerySystemInformation` | `SystemKernelDebuggerInformation` | ScyllaHide; patch the result struct |
| `CloseHandle` invalid handle | raises under debugger | ScyllaHide; skip the exception handler |
| PEB `NtGlobalFlag` | heap flags `0x70`, `FLG_HEAP_*` in heap header | clear flags / ScyllaHide |
| timing `rdtsc` / `QueryPerformanceCounter` | delta threshold | patch/patch-JIT, HyperDbg, trace |
| hardware BP check | `DR0-DR7` via `GetThreadContext` | hardware bps + ScyllaHide, or clear DR in context |
| exception-based checks | SEH/VEH see debug events first | pass exceptions to program (`Shift+F7`/`F9`), patch handler |
| TLS callbacks / early checks | run before entry | breakpoint on TLS callback, or static check first |
| kernel/user debug objects | `ObjectTypes\DebugObject` handles | ScyllaHide / TitanHide / HyperDbg |

When the check sits in a gate: classify with `crackme`, handle the gate first, then
return to the main check.

## Crash triage

- Note exception code (`0xC0000005` access violation, `0xC0000094` div by zero,
  `0xC00000FD` stack overflow, `0x80000003` breakpoint, `0xC000001D` illegal insn).
- Registers + stack at the fault: call stack view (`Alt+K`), SEH chain, last error.
- Read/write operand, guard page, corrupted return address, bad vtable/function pointer,
  stack pivot. Break on the faulting address's writers via `Find references` / memory bp.
- First-chance vs second-chance: log first-chance exceptions (`Options > Events`).
- For injected modules / unpacked code use PE-sieve: `pe-sieve.exe /pid N /dmode 3`.

## Runtime inspection

- API Monitor: raw Win32 call arguments/returns (great for crypto, file, registry, net).
- Procmon: file/registry/network events (filter to the process, drop noise).
- Frida: `frida -f app.exe -l hook.js` or `frida-trace -f app.exe -i "strcmp" -i "recv*"`;
  Interceptor.attach on a native function, `Memory.scanSync` for patterns, `ObjC`/Java
  bridges for mobile. Useful when restarting under x64dbg is awkward.
- Cheat Engine for memory scanning values/structures and pointer maps (watch for anti-cheat).

## Deliverables

- The bypass applied, the exact address/module + original bytes, and the session evidence
  (breakpoint hit, register state, log excerpt).
- A reproducible script when the fix is mechanical (x64dbg script, Frida hook, Python pwntools).
