; Inno Setup 6 script: KaliCode per-user installer (no admin prompt).
; Build with tools\installer\build-setup.ps1 -> dist\KaliCode-Setup-1.0.0.exe
; Files come from tools\installer\stage (staged by build-setup.ps1: local launcher exe,
; node.exe, engine\, app\ui\, bin\wireproxy.exe, docs\).

#define AppName "KaliCode"
#define AppVersion "1.0.0"
#define AppPublisher "grim-technologies-arch"
#define AppURL "https://github.com/grim-technologies-arch/KaliCode"

[Setup]
AppId={{7E2C4B1A-5D3F-4A8E-9C24-0A1B2C3D4E5F}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
AppUpdatesURL={#AppURL}/releases
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\dist
OutputBaseFilename=KaliCode-Setup-{#AppVersion}
SetupIconFile=..\..\app\ui\icon.ico
UninstallDisplayIcon={app}\KaliCode.exe
UninstallDisplayName={#AppName} {#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\KaliCode.exe"; WorkingDir: "{app}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\KaliCode.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\KaliCode.exe"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

; NOTE: no [UninstallDelete] for {localappdata}\KaliCode\runtime — a portable-exe copy may be
; running from that folder; Inno would delete it out from under the live engine (observed).
