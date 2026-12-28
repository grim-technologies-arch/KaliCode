---
name: unpacking-and-dumping
description: Unpack packed or protected Windows executables. Use for packer/compiler fingerprinting with Detect It Easy, UPX unpacking, OEP (original entry point) hunting, dump and import reconstruction with Scylla or PE-sieve, .NET deobfuscation, and rebuilding a loadable image. Covers Themida/VMProtect/Enigma/custom packers at the memory-dump level.
---

# Unpacking and Dumping

## 1. Fingerprint

- `die` / `diec` on the sample: packer, protector, compiler, .NET flag, entropy.
- `zword inspect_artifact <path>` and `zword read_pe_resources` (use `search`/`discover_tools`
  for extra readers) or PE-bear for sections, sizes, virtual vs raw, imports.
- Signals of packing: high entropy `.text`/packed section, few imports (often only
  `LoadLibrary`/`GetProcAddress`), entry point outside executable section, writable +
  executable sections, section names like `UPX0/UPX1/.themida/.vmp0/.vmp1/ASPack`.
- Classic UPX: `upx -d sample.exe -o unpacked.exe` first (fastest win). Verify with `die`.

## 2. Generic unpack (custom/unknown packer)

1. Open in x64dbg (ScyllaHide profile on). Break on the packer entry.
2. Find the OEP:
   - Run to the first jump into a region that was originally a code section; watch `EIP`
     land in `.text`.
   - Hardware bp on the `.text` section (or "Execute" breakpoint) / memory bp on the
     original entry guess.
   - Stack trick: at the first `popad`/tail jump, watch the stack for the pushed OEP
     (`ESP` -> return address) and breakpoint it.
   - Trace into until the code stops looking like a decompressor stub.
3. At OEP: dump the process with Scylla (`Plugins > Scylla`, pick the process, dump) or
   PE-sieve (`pe-sieve.exe /pid N /dmode 3 /out dump`).
4. Fix the IAT: in Scylla, IAT autosearch -> Get Imports -> fix dumped PE / rebuild.
   Check unresolved imports manually; rebuild with PE-bear or Scylla.
5. Verify: `die` on the dump, run it, check imports resolve, entry lies in `.text`,
   sections look sane.

## 3. PE-sieve / memory dumps

- `pe-sieve.exe /pid N /dmode 3` dumps modules with reconstructed PE headers.
- `pe-sieve.exe /pid N /shellc /dmode 3` when injected code is in mapped regions.
- ScyllaHide needed if the process refuses to attach or runs checks.
- For process hollowing / manual mapping, dump the module image and rebuild the header
  as PE if missing (`pe-sieve` often reconstructs headers).

## 4. VMProtect / Themida / Enigma protector notes

- They virtualize selected functions and wrap the packer; a full dump still leaves
  virtualized handlers. Dump at OEP works for the non-virtualized parts.
- Locate VM entry/handlers via `jmp` into protector sections; devirtualization is manual
  or via trace-lift tools. For many cracks the decision point is in non-virtualized code
  — check first before attacking the VM.
- Anti-debug is aggressive: use Kernel-mode bypass (HyperDbg/TitanHide) or patch checks
  in memory; ScyllaHide with the matching profile covers the user-mode layer.
- Hardware breakpoints on memory access are safer than software breakpoints (self-CRC).

## 5. .NET packers / obfuscators

- ConfuserEx, SmartAssembly, Agile.NET, Eazfuscator, .NET Reactor: run de4dot-cex first
  (`%USERPROFILE%\re-tools\de4dot-cex\de4dot-x64.exe sample.exe -o clean.exe`), then open
  the output in dnSpyEx. See `dotnet-reversing`.
- .NET loader stubs (`Assembly.Load` from resource): dump the decrypted assembly from
  memory with PE-sieve or a dnlib/Python script, or let dnSpy break on `Assembly.Load`.

## 6. Rebuild checklist

- Dumped entry point == OEP found; sections mapped at `OptionalHeader.ImageBase`.
- IAT valid: every called import points into a real DLL export (Scylla report).
- File runs without the original packer; hash recorded.
- Document: packer id/version, OEP VA, dump offset, IAT fix method, any runtime patches.
