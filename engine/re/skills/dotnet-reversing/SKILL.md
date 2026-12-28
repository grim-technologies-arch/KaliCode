---
name: dotnet-reversing
description: Reverse engineer, deobfuscate, edit and crack .NET assemblies on Windows. Use for dnSpyEx/ILSpy decompilation, IL and C# patching with Save Module, de4dot-cex deobfuscation (ConfuserEx, SmartAssembly, Agile.NET, Eazfuscator, .NET Reactor), strong-name and metadata handling, and reading .NET metadata with dnfile or Zword.
---

# .NET Reversing

## 1. Identify

- `die sample.exe` — flags ".NET" and the obfuscator/protector; `diec` for text output.
- `zword inspect_artifact sample.exe` shows sections/metadata; `zword metadata` for
  managed metadata (types/methods), and `zword decompile` works on many .NET binaries
  too (check the result against dnSpyEx if it looks low-level).
- `dnspy sample.exe` (or `dnspy` GUI, drag the file in). `ilspycmd sample.exe` for a
  C# project dump (`-p -o out_dir`).

## 2. Deobfuscate first

`%USERPROFILE%\re-tools\de4dot-cex\de4dot-x64.exe sample.exe -o clean.exe`

- ConfuserEx: `-o clean.exe`; add `--dont-rename` if names matter, `--keep-types` etc.
- SmartAssembly / Agile.NET / Eazfuscator / .NET Reactor: de4dot auto-detects; read its
  output for the detected obfuscator.
- If de4dot fails: check for a custom string decryptor / proxy call (dnSpy -> find calls
  to the decryptor, set breakpoints, force the decrypted value or patch the decryptor).
- Control-flow flattening: look for a switch dispatcher in the method; rebuild by
  following the state variable, or let de4dot handle standard ConfuserEx.

## 3. Analyze in dnSpyEx

- Tree: Assembly -> Namespace -> Type -> Method. Decompile to C# (language dropdown) or
  IL. Use "Analyze" to find usages/references; search for strings (Ctrl+Shift+F) —
  looks in metadata/decompiled IL.
- Entry point (`<Module>::Main` or `Program.Main`), registration/license classes,
  key/expiry/decrypt helpers. Walk from fail messages ("invalid", "expired", "trial")
  to the branch that decides.
- Debugging: set breakpoints in dnSpy (`F9`) and run (`F5`) — the built-in debugger can
  bypass anti-debug traps and lets you edit values at runtime.

## 4. Patch

- **IL edit**: right-click method -> Edit IL Instructions; common flips:
  - force true: `ldc.i4.1; ret`
  - force false: `ldc.i4.0; ret`
  - remove a call/check: replace with `nop` or delete the instructions
  - branch flip: `brtrue`/`brfalse` swap, or replace conditional with `br <target>`
  - return a constant string: `ldstr "..."; ret`
- **C# edit**: right-click class/method -> Edit Class (C#) / Edit Method; fix compile
  errors, then save. dnSpy compiles the method to IL on Save Module.
- Save: `File -> Save Module...` (writes a new copy or overwrite — keep the original).
- Strong name / signature: editing invalidates the strong-name signature; most loaders
  do not verify or verification is skipped for fully trusted assemblies. If the target
  does, strip the strong name (de4dot `--strtok`/`--no-strong-name` or dnSpy
  "Remove Assembly Strong Name" extension) or patch the verification call.
- Mixing modes / ReadyToRun / NativeAOT: if methods show as native stubs, the assembly
  was AOT compiled — switch to the native workflow (`re-toolkit`).

## 5. Scripted analysis / keygen

- `dnfile` (Python) parses .NET metadata (types, methods, user strings, resources).
- `zword` for function-level decompilation and xrefs on managed PE where supported.
- For a keygen, port the serial-check method to Python (`python312`), test against the
  check via dnSpy debug (set breakpoint, compare locals) or by running the app.

## 6. Verify

- Run the saved assembly, exercise the licensed flow, confirm the success path.
- Record: original hash, patches (method + IL before/after or C# diff), dnSpy version,
  de4dot command line, output hash.
- Obfuscated runtime behavior (resource decryptors) may need running in a VM/sandbox or
  tracing with Frida (`frida-trace -f app.exe`) / API Monitor.
