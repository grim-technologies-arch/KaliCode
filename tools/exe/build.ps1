# language: PowerShell, file: tools/exe/build.ps1
# Builds dist\KaliCode.exe: a portable win-x64 launcher with the whole runtime embedded
# (node.exe + engine\ + app\ui\ + bin\wireproxy.exe + docs) as the resource KaliCode.payload.zip.
# Needs: node.exe on PATH (or C:\Program Files\nodejs), csc.exe from .NET Framework 4.x.
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$work = Join-Path $env:TEMP "kalicode-exe-build"
if (Test-Path $work) { Remove-Item -Recurse -Force $work }
$stage = Join-Path $work "stage"
New-Item -ItemType Directory -Path $stage -Force | Out-Null

$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $node)) { throw "node.exe not found - install Node >= 20" }
Copy-Item $node (Join-Path $stage "node.exe")

function Copy-Tree($rel) {
    $src = Join-Path $root $rel
    $dst = Join-Path $stage $rel
    robocopy $src $dst /E /XD node_modules /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $rel ($LASTEXITCODE)" }
    $global:LASTEXITCODE = 0
}
Copy-Tree "engine"
Copy-Tree "app\ui"
Copy-Tree "bin"
Copy-Tree "docs"
Copy-Item (Join-Path $root "KaliCode.cmd") $stage
Copy-Item (Join-Path $root "README.md") $stage

$zip = Join-Path $work "KaliCode.payload.zip"
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
"payload zip: {0:N1} MB" -f ((Get-Item $zip).Length / 1MB)

$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { throw "csc.exe not found (.NET Framework 4.x)" }
$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$out = Join-Path $dist "KaliCode.exe"
$icon = Join-Path $root "app\ui\icon.ico"
$src = Join-Path $root "tools\exe\launcher.cs"
& $csc /nologo /target:winexe /optimize+ /codepage:65001 "/out:$out" "/win32icon:$icon" "/resource:$zip,KaliCode.payload.zip" /r:System.dll /r:System.Core.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll $src
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
$h = (Get-FileHash -Algorithm SHA256 $out).Hash.ToLower()
"built: {0}  ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB)
"sha256: $h"
