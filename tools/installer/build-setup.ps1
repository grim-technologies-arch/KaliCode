# language: PowerShell, file: tools/installer/build-setup.ps1
# Builds dist\KaliCode-Setup-1.0.0.exe with Inno Setup 6 (ISCC.exe).
# Stages an installed layout: local launcher exe (launcher.cs, no embedded zip) + node.exe
# + engine\ + app\ (Electron desktop shell, with app\node_modules\electron\dist) + app\ui\ + bin\ + docs\.
# Per-user install to %LOCALAPPDATA%\Programs\KaliCode.
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$stage = Join-Path $PSScriptRoot "stage"
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

function Copy-Tree($rel) {
    $src = Join-Path $root $rel
    $dst = Join-Path $stage $rel
    robocopy $src $dst /E /XD node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $rel ($LASTEXITCODE)" }
    $global:LASTEXITCODE = 0
}

$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $node)) { throw "node.exe not found - install Node >= 20" }
Copy-Item $node (Join-Path $stage "node.exe")
Copy-Tree "engine"
Copy-Tree "app\ui"
Copy-Tree "bin"
Copy-Tree "docs"
Copy-Item (Join-Path $root "README.md") (Join-Path $stage "README.md")

# Electron desktop shell: entry files + bundled runtime (the installed app opens its own window)
$appStage = Join-Path $stage "app"
New-Item -ItemType Directory -Path $appStage -Force | Out-Null
Copy-Item (Join-Path $root "app\main.cjs"), (Join-Path $root "app\preload.cjs"), (Join-Path $root "app\package.json") $appStage
$electronDist = Join-Path $root "app\node_modules\electron\dist"
if (-not (Test-Path $electronDist)) { throw "electron dist missing at $electronDist - run npm install in app\" }
$edStage = Join-Path $appStage "node_modules\electron\dist"
robocopy $electronDist $edStage /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy electron dist failed ($LASTEXITCODE)" }
$global:LASTEXITCODE = 0

$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { throw "csc.exe not found (.NET Framework 4.x)" }
$icon = Join-Path $root "app\ui\icon.ico"
$src = Join-Path $root "tools\exe\launcher.cs"
$localExe = Join-Path $stage "KaliCode.exe"
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/out:$localExe" "/win32icon:$icon" /r:System.dll /r:System.Core.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll $src
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }

$iscc = Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $iscc)) { $iscc = "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" }
if (-not (Test-Path $iscc)) { throw "ISCC.exe not found - install Inno Setup 6" }
& $iscc /Qp (Join-Path $PSScriptRoot "kalicode.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }

$out = Join-Path $root "dist\KaliCode-Setup-1.0.0.exe"
if (-not (Test-Path $out)) { throw "expected installer missing: $out" }
$h = (Get-FileHash -Algorithm SHA256 $out).Hash.ToLower()
"built: {0}  ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB)
"sha256: $h"
