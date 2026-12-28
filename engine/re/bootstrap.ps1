#requires -Version 5.1
<#
  KaliCode RE toolchain bootstrap -- check / auto-install reverse engineering tools.
  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File bootstrap.ps1 -Check
    powershell -NoProfile -ExecutionPolicy Bypass -File bootstrap.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File bootstrap.ps1 -Only zword,detect-it-easy
    powershell -NoProfile -ExecutionPolicy Bypass -File bootstrap.ps1 -Only pip -Force
  -Check reports only. Without -Check, missing tools are installed (scoop / pip / GitHub release zip).
  Every install is best-effort: failures print [warn] and the run continues. Exit 0 if all requested
  tools are present afterwards (or in -Check mode), 1 if something is still missing.
#>
param(
  [switch]$Check,
  [string[]]$Only = @(),
  [switch]$SkipPip,
  [switch]$Force
)

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

$Shims = Join-Path $env:USERPROFILE "scoop\shims"
if ((Test-Path -LiteralPath $Shims) -and ($env:PATH -notlike "*$Shims*")) { $env:PATH = "$Shims;$env:PATH" }
$ReTools = Join-Path $env:USERPROFILE "re-tools"
$ZwordVer = "0.2.6"
$ZwordDir = Join-Path $env:LOCALAPPDATA "Programs\zword\$ZwordVer"
$ScoopApps = Join-Path $env:USERPROFILE "scoop\apps"

$PipPackages = @(
  "capstone", "keystone-engine", "unicorn", "lief", "pefile", "pyelftools", "dnfile",
  "yara-python", "ropper", "ROPgadget", "pwntools", "frida-tools", "flare-capa",
  "vivisect", "miasm", "triton-library", "speakeasy-emulator", "qiling", "angr",
  "pypykatz", "minidump", "androguard"
)

function Have-Command([string]$name) {
  if (-not $name) { return $false }
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Get-ItemOk($it) {
  foreach ($c in @($it.cmds)) { if ($c -and (Have-Command $c)) { return $true } }
  foreach ($p in @($it.paths)) { if ($p -and (Test-Path -LiteralPath $p)) { return $true } }
  return $false
}

function Ensure-Scoop {
  if (Have-Command "scoop") { return $true }
  Write-Host "[install] scoop (per-user package manager)"
  try {
    Set-ExecutionPolicy -Scope CurrentUser RemoteSigned -Force -ErrorAction SilentlyContinue
    Invoke-Expression (Invoke-RestMethod -Uri "https://get.scoop.sh")
  } catch {
    Write-Host "[warn] scoop install failed: $($_.Exception.Message)"
  }
  if ((Test-Path -LiteralPath $Shims) -and ($env:PATH -notlike "*$Shims*")) { $env:PATH = "$Shims;$env:PATH" }
  return (Have-Command "scoop")
}

function Ensure-Bucket([string]$name) {
  if (-not $name) { return }
  $list = (& scoop bucket list 2>$null | Out-String)
  if ($list -notmatch ("(?m)^\s*" + [regex]::Escape($name) + "\s")) {
    & scoop bucket add $name 2>&1 | Out-Null
  }
}

function Install-ScoopPackage([string]$pkg, [string]$bucket) {
  if (-not (Ensure-Scoop)) { Write-Host "[warn] scoop unavailable -- cannot install $pkg"; return $false }
  if ($bucket) { Ensure-Bucket $bucket }
  Write-Host "[install] scoop install $pkg"
  $out = (& scoop install $pkg 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[warn] scoop install $pkg failed ($LASTEXITCODE)"
    $last = ($out.Trim() -split "`r?`n" | Select-Object -Last 1)
    if ($last) { Write-Host "        $last" }
    return $false
  }
  return $true
}

function Install-Zword {
  $url = "https://github.com/sai2fast/zword/releases/download/v$ZwordVer/zword-v$ZwordVer-x86_64-pc-windows-msvc.zip"
  $zip = Join-Path $env:TEMP "zword-v$ZwordVer-x64.zip"
  try {
    Write-Host "[install] zword $ZwordVer (official GitHub release zip)"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    New-Item -ItemType Directory -Force -Path $ZwordDir | Out-Null
    Expand-Archive -Path $zip -DestinationPath $ZwordDir -Force
    $exe = Get-ChildItem -Path $ZwordDir -Recurse -Filter "zword.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { throw "zword.exe not found after extract" }
    $dir = $exe.DirectoryName
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not $userPath) { $userPath = "" }
    if (($userPath -split ";") -notcontains $dir) {
      $newPath = ($userPath.TrimEnd(";") + ";" + $dir).TrimStart(";")
      [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    }
    if ($env:PATH -notlike "*$dir*") { $env:PATH = "$dir;$env:PATH" }
    return (Have-Command "zword")
  } catch {
    Write-Host "[warn] zword direct install failed: $($_.Exception.Message); trying scoop"
    return (Install-ScoopPackage "zword" "main")
  }
}

function Install-GithubZip($it) {
  try {
    Write-Host "[install] $($it.repo) latest release zip -> $($it.dest)"
    $headers = @{ "User-Agent" = "kalicode-re-bootstrap"; "Accept" = "application/vnd.github+json" }
    $rel = Invoke-RestMethod -Uri ("https://api.github.com/repos/" + $it.repo + "/releases/latest") -Headers $headers
    $assets = @($rel.assets) | Where-Object { $_.name -match "\.zip$" -and (-not $it.asset -or $_.name -match $it.asset) }
    if (-not $assets -or @($assets).Count -eq 0) { throw "no matching zip asset" }
    $pick = @($assets) | Where-Object { $_.name -match "(x64|amd64|x86_64|64-bit|64)" } | Select-Object -First 1
    if (-not $pick) { $pick = @($assets) | Select-Object -First 1 }
    $zip = Join-Path $env:TEMP ("ch-" + ($it.repo -replace "/", "-") + "-" + $pick.name)
    Invoke-WebRequest -Uri $pick.browser_download_url -OutFile $zip -UseBasicParsing
    New-Item -ItemType Directory -Force -Path $it.dest | Out-Null
    Expand-Archive -Path $zip -DestinationPath $it.dest -Force
    return $true
  } catch {
    Write-Host "[warn] $($it.id): $($_.Exception.Message)"
    return $false
  }
}

function Get-PipState {
  $py = Get-Command "python312" -ErrorAction SilentlyContinue
  if (-not $py) { return @{ ok = $false; missing = $PipPackages; reason = "python312 missing" } }
  $freeze = (& $py.Source -m pip list --format=freeze 2>$null | Out-String)
  $have = @()
  foreach ($line in ($freeze -split "`r?`n")) {
    if ($line -match "^([^=]+)==") { $have += $matches[1].ToLower() }
  }
  $missing = @()
  foreach ($p in $PipPackages) { if ($have -notcontains $p.ToLower()) { $missing += $p } }
  return @{ ok = ($missing.Count -eq 0); missing = $missing; reason = "" }
}

function Install-PipStack {
  $state = Get-PipState
  if ($state.ok) { return $true }
  if (-not (Have-Command "python312")) {
    if (-not (Install-ScoopPackage "python312" "versions")) { Write-Host "[warn] python312 unavailable"; return $false }
  }
  $py = Get-Command "python312" -ErrorAction SilentlyContinue
  if (-not $py) { Write-Host "[warn] python312 still unavailable"; return $false }
  $install = @($state.missing)
  if ($Force) { $install = $PipPackages }
  Write-Host ("[install] pip: " + ($install -join " "))
  & $py.Source -m pip install --upgrade @install 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Host "[warn] pip install exited $LASTEXITCODE"; return $false }
  return $true
}

# id, label, kind, test hints, install hints
$Items = @(
  @{ id = "zword";         label = "zword CLI + zword-mcp (binary RE engine)"; kind = "zword"; cmds = @("zword", "zword-mcp"); paths = @($ZwordDir) },
  @{ id = "python312";     label = "Python 3.12 (scoop versions/python312)"; kind = "scoop"; pkg = "python312"; bucket = "versions"; cmds = @("python312") },
  @{ id = "detect-it-easy";label = "Detect It Easy (packer/compiler ID)"; kind = "scoop"; pkg = "detect-it-easy"; bucket = "extras"; cmds = @("die", "diec") },
  @{ id = "ghidra";        label = "Ghidra 12 (decompiler)"; kind = "scoop"; pkg = "ghidra"; bucket = "extras"; cmds = @("ghidraRun") },
  @{ id = "temurin25-jdk"; label = "Temurin JDK 25 (for Ghidra)"; kind = "scoop"; pkg = "temurin25-jdk"; bucket = "java"; cmds = @("java") },
  @{ id = "x64dbg";        label = "x64dbg / x32dbg (debugger)"; kind = "scoop"; pkg = "x64dbg"; bucket = "extras"; cmds = @("x64dbg", "x32dbg") },
  @{ id = "dnspyex";       label = "dnSpyEx (.NET decompiler/editor)"; kind = "scoop"; pkg = "dnspyex"; bucket = "extras"; cmds = @("dnspy") },
  @{ id = "ilspy";         label = "ILSpy (.NET decompiler)"; kind = "scoop"; pkg = "ilspy"; bucket = "extras"; cmds = @("ilspy", "ilspycmd") },
  @{ id = "cutter";        label = "Cutter (rizin GUI)"; kind = "scoop"; pkg = "cutter"; bucket = "extras"; cmds = @("cutter") },
  @{ id = "radare2";       label = "radare2"; kind = "scoop"; pkg = "radare2"; bucket = "main"; cmds = @("radare2", "r2") },
  @{ id = "rizin";         label = "rizin"; kind = "scoop"; pkg = "rizin"; bucket = "main"; cmds = @("rizin", "rz-bin") },
  @{ id = "imhex";         label = "ImHex (hex editor)"; kind = "scoop"; pkg = "imhex"; bucket = "extras"; cmds = @("imhex") },
  @{ id = "pe-bear";       label = "PE-bear (PE editor)"; kind = "scoop"; pkg = "pe-bear"; bucket = "extras"; cmds = @("pe-bear") },
  @{ id = "upx";           label = "UPX (packer/unpacker)"; kind = "scoop"; pkg = "upx"; bucket = "main"; cmds = @("upx") },
  @{ id = "yara";          label = "YARA"; kind = "scoop"; pkg = "yara"; bucket = "main"; cmds = @("yara") },
  @{ id = "yara-x";        label = "YARA-X"; kind = "scoop"; pkg = "yara-x"; bucket = "main"; cmds = @("yr") },
  @{ id = "llvm";          label = "LLVM tools (objdump etc.)"; kind = "scoop"; pkg = "llvm"; bucket = "main"; cmds = @("llvm-objdump") },
  @{ id = "7zip";          label = "7-Zip"; kind = "scoop"; pkg = "7zip"; bucket = "main"; cmds = @("7z") },
  @{ id = "retdec";        label = "RetDec (decompiler)"; kind = "scoop"; pkg = "retdec"; bucket = "main"; cmds = @("retdec-decompiler") },
  @{ id = "sysinternals";  label = "Sysinternals (Procmon/Procexp)"; kind = "scoop"; pkg = "sysinternals"; bucket = "extras"; cmds = @("procmon", "procexp") },
  @{ id = "systeminformer";label = "System Informer"; kind = "scoop"; pkg = "systeminformer"; bucket = "extras"; cmds = @("systeminformer") },
  @{ id = "qemu";          label = "QEMU (full-system emulation)"; kind = "scoop"; pkg = "qemu"; bucket = "main"; cmds = @("qemu-system-x86_64") },
  @{ id = "bochs";         label = "Bochs (emulator)"; kind = "scoop"; pkg = "bochs"; bucket = "main"; cmds = @("bochs") },
  @{ id = "cheat-engine";  label = "Cheat Engine (memory scanner)"; kind = "scoop"; pkg = "cheat-engine"; bucket = "extras"; cmds = @("cheat-engine"); paths = @((Join-Path $ScoopApps "cheat-engine\current")) },
  @{ id = "wireshark";     label = "Wireshark"; kind = "scoop"; pkg = "wireshark"; bucket = "extras"; cmds = @("wireshark") },

  @{ id = "pe-sieve";      label = "PE-sieve (memory dump / unpack)"; kind = "github"; repo = "hasherezade/pe-sieve"; dest = (Join-Path $ReTools "pe-sieve"); asset = "pe-sieve"; paths = @((Join-Path $ReTools "pe-sieve\pe-sieve.exe"), (Join-Path $ReTools "pe-sieve64\pe-sieve64.exe")) },
  @{ id = "scylla";        label = "Scylla (IAT rebuild)"; kind = "github"; repo = "NtQuery/Scylla"; dest = (Join-Path $ReTools "Scylla"); paths = @((Join-Path $ReTools "Scylla\Scylla_x64.exe")) },
  @{ id = "scyllahide";    label = "ScyllaHide (x64dbg anti-anti-debug)"; kind = "github"; repo = "x64dbg/ScyllaHide"; dest = (Join-Path $ReTools "ScyllaHide"); paths = @((Join-Path $ReTools "ScyllaHide")) },
  @{ id = "de4dot-cex";    label = "de4dot-cex (.NET deobfuscator)"; kind = "github"; repo = "ViRb3/de4dot-cex"; dest = (Join-Path $ReTools "de4dot-cex"); paths = @((Join-Path $ReTools "de4dot-cex\de4dot-x64.exe")) },
  @{ id = "titanhide";     label = "TitanHide (kernel anti-anti-debug)"; kind = "github"; repo = "mrexodia/TitanHide"; dest = (Join-Path $ReTools "TitanHide"); paths = @((Join-Path $ReTools "TitanHide")) },
  @{ id = "hyperdbg";      label = "HyperDbg (hypervisor debugger)"; kind = "github"; repo = "HyperDbg/HyperDbg"; dest = (Join-Path $ReTools "HyperDbg"); paths = @((Join-Path $ReTools "HyperDbg")) },

  @{ id = "pestudio";      label = "PEStudio (PE triage)"; kind = "manual"; paths = @((Join-Path $ReTools "PEStudio")); note = "download pestudio.zip from winitor.com and extract to %USERPROFILE%\re-tools\PEStudio" },
  @{ id = "apimonitor";    label = "API Monitor v2r13"; kind = "manual"; paths = @((Join-Path $ReTools "APIMonitor")); note = "install API Monitor from rohitab.com into %USERPROFILE%\re-tools\APIMonitor" },
  @{ id = "cffexplorer";   label = "CFF Explorer"; kind = "manual"; paths = @((Join-Path $ReTools "CFFExplorer")); note = "extract CFF Explorer from explorer-suite.com into %USERPROFILE%\re-tools\CFFExplorer" }
)

$want = @()
$onlyMode = $false
if ($Only.Count -gt 0) {
  $onlyMode = $true
  $want = @($Only | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim().ToLower() } | Where-Object { $_ })
  foreach ($w in $want) {
    if ($w -eq "pip" -or $w -eq "all") { continue }
    if (-not ($Items | Where-Object { $_.id.ToLower() -eq $w })) { Write-Host "[warn] unknown tool id: $w" }
  }
  $selected = @($Items | Where-Object { $want -contains $_.id.ToLower() -or ($want -contains "all") })
  $doPip = (($want -contains "pip") -or ($want -contains "all") -or ($want -contains "python312")) -and (-not $SkipPip)
} else {
  $selected = $Items
  $doPip = -not $SkipPip
}

$missing = 0
foreach ($it in $selected) {
  $ok = Get-ItemOk $it
  if ($ok) {
    Write-Host ("[ok]   {0,-16} {1}" -f $it.id, $it.label)
    continue
  }
  if ($Check) {
    Write-Host ("[--]   {0,-16} {1}" -f $it.id, $it.label)
    if ($it.kind -eq "manual") { Write-Host ("       manual: " + $it.note) }
    $missing++
    continue
  }
  switch ($it.kind) {
    "zword"  { Install-Zword | Out-Null }
    "scoop"  { Install-ScoopPackage $it.pkg $it.bucket | Out-Null }
    "github" { Install-GithubZip $it | Out-Null }
    "manual" { Write-Host ("[manual] " + $it.id + ": " + $it.note) }
  }
  if (Get-ItemOk $it) {
    Write-Host ("[ok]   {0,-16} {1}" -f $it.id, $it.label)
  } else {
    Write-Host ("[--]   {0,-16} {1}  (still missing)" -f $it.id, $it.label)
    $missing++
  }
}

if ($doPip -or ($Check -and -not $onlyMode)) {
  $ps = Get-PipState
  if ($ps.ok) {
    Write-Host ("[ok]   {0,-16} {1}" -f "pip", ("Python RE stack (" + $PipPackages.Count + " packages)"))
  } elseif ($Check) {
    Write-Host ("[--]   {0,-16} {1}" -f "pip", ("Python RE stack missing " + $ps.missing.Count + ": " + ($ps.missing -join ", ")))
    if ($ps.reason) { Write-Host ("       " + $ps.reason) }
    $missing++
  } else {
    $installPip = $doPip
    if ($installPip) {
      Install-PipStack | Out-Null
      $ps = Get-PipState
    }
    if ($ps.ok) {
      Write-Host ("[ok]   {0,-16} {1}" -f "pip", ("Python RE stack (" + $PipPackages.Count + " packages)"))
    } else {
      Write-Host ("[--]   {0,-16} {1}" -f "pip", ("still missing: " + ($ps.missing -join ", ")))
      $missing++
    }
  }
}

if ($Check) {
  if ($missing -gt 0) { Write-Host ("`n$missing item(s) missing. Run without -Check to install (or -Only <ids>).") }
  else { Write-Host "`nAll RE tools present." }
  exit 0
}

if ($missing -gt 0) {
  Write-Host ("`n$missing item(s) still missing. Re-run -Check or install the manual items above." )
  exit 1
}
Write-Host "`nRE toolchain complete."
exit 0
