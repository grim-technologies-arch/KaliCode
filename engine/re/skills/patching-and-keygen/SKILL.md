---
name: patching-and-keygen
description: Locate the decision point in a binary and patch it or recover its serial/keygen algorithm. Use for byte patches, branch flips, NOPs, return-value edits, PE file-offset math, PE checksum and self-integrity handling, serial algorithm recovery, keygen scripts, and verifying that a patch or serial reaches the success path.
---

# Patching and Keygen

## 1. Find the decision point

- Walk backwards from the fail path (error string xref, `MessageBox` "invalid", exit
  code, failure function) to the conditional branch that selects it.
- With Zword: `find_string` on the failure text -> `xrefs` / `callers` -> `decompile`
  the containing function -> `instructions_at` at the branch for bytes + file offset.
- With x64dbg: set a breakpoint on the failure string access / API, trigger the check in
  the UI, examine the compare (`cmp`, `test`) and jump above it.
- Record: deciding VA, branch instruction, branch bytes, taken/not-taken meaning.

## 2. Patch patterns (x86/x64)

| intent | original | replacement |
|---|---|---|
| flip conditional jump short | `74 xx` (JE) / `75 xx` (JNE) | swap opcode (`75 xx` / `74 xx`) |
| flip conditional jump near | `0F 84 xx xx xx xx` / `0F 85 ...` | swap (`0F 85` / `0F 84`) |
| always take the branch | conditional jump | `EB <disp8>` (short) or `E9 <disp32>` + NOPs |
| never take the branch | conditional jump | NOP the jump (`90` * length) |
| force true return | `xor eax,eax` (`31 C0`) / `mov eax,0` (`B8 00 00 00 00`) | `mov eax,1` (`B8 01 00 00 00`) or `push 1; pop rax` (`6A 01 58`) |
| force false return | `mov eax,1` | `xor eax,eax` (`31 C0`) / `xor rax,rax` (`48 31 C0`) |
| skip a call check | `call check` | NOP the call, or patch the callee's fail return |

Use `x64dbg` to test in memory first (right-click -> Assemble, or Space to edit), then
apply the same bytes to a copy of the file.

## 3. VA -> file offset

For a PE section: `file_offset = VA - ImageBase - section.VirtualAddress + section.PointerToRawData`
(clamp into the section; use the section that contains the RVA). Tools that already
report file offsets (Zword `instructions_at`, x64dbg dump, PE-bear, `pefile`) are safer
than hand math. Always read the original bytes at the offset and compare against the
disassembly before writing.

## 4. Patch hygiene

- Work on a copy (`sample.patched.exe`); never overwrite the original.
- Re-check the byte sequence; write only the changed bytes; keep a `.patch.txt` note
  with offset, original, replacement, VA, and reason.
- PE checksum: optional for most loaders; update with `pefile` if the target or a loader
  validates it. Signature checks (Authenticode) and self-CRC / anti-tamper must be
  handled separately — patch the check itself, restore the bytes in memory, or patch
  during load.
- .NET: edit IL/C# in dnSpyEx and save (`File -> Save Module`), or patch the method body
  bytes in the PE; see `dotnet-reversing`.
- Verify: run the patched copy down the success path and paste the output.

## 5. Keygen routes

1. **Literal compare** — the expected string sits in `.rdata` or is built on the stack;
   extract it directly (strings, `decompile`, debugger registers).
2. **Per-byte compare** — a loop checks each input byte against a table or simple
   transform; invert per byte.
3. **Checksum / hash** — if a hash equality gates the branch, recovery is infeasible:
   patch instead (or find a preimage if it is a weak checksum like CRC32).
4. **Computed serial** — recover the algorithm from the check function:
   - identify input length/charset constraints;
   - map each transformation (XOR, add/sub, rotate, LCG, rolling hash, CRC, base32/base64
     alphabet, per-position table);
   - reimplement in Python (`python312`), verify with Zword `emulate_function` or by
     running the target;
   - test at least one negative serial to prove the check still rejects.
5. Output: a standalone keygen script (`python312 keygen.py <name>`), the algorithm in
   plain words, and the verified serial + transcript.

## 6. Verification checklist

- Original bytes at offset match the disassembly.
- Patched copy differs only at the reported offsets (hash before/after).
- Target accepts the serial or the patched binary reaches the success path; negative
  cases still fail (unless intentionally bypassed).
- Evidence: addresses, offsets, bytes, tool calls, run output.
