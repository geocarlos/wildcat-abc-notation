; Inno Setup script - per-machine install of Wildcat ABC Notation into Program Files.
; Build via build.ps1 (it runs PyInstaller first), or:  ISCC.exe installer\WildcatABC.iss

#define AppName      "Wildcat ABC Notation"
#define AppExe       "WildcatABC.exe"
#define AppProgId    "WildcatABC.Notation"
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{9CD6ED82-16CC-4A4F-9255-5A0CF3A98E42}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Wildcat
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
; All users: require elevation and install per machine.
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir=..\dist\installer
OutputBaseFilename=WildcatABC-Setup-{#AppVersion}
SetupIconFile=..\src\wildcat_abc_notation\assets\icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ChangesAssociations=yes
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "fileassoc"; Description: "Associate with ABC notation files (.abc)"; GroupDescription: "File associations:"

[Files]
Source: "..\dist\WildcatABC\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\samples\*.abc"; DestDir: "{app}\samples"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion isreadme
Source: "..\LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion
; The offline sound bank is rendered from GeneralUser GS; its license travels with the app.
Source: "GeneralUser-GS-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
; Explorer icon for ABC files (the app itself keeps the Wildcat icon).
Source: "..\src\wildcat_abc_notation\assets\abc-file.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autoprograms}\{#AppName} - Sample tunebook"; Filename: "{app}\{#AppExe}"; Parameters: """{app}\samples\03-tunebook.abc"""
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
; ProgID (HKA = HKLM for an admin install, so it applies to all users)
Root: HKA; Subkey: "Software\Classes\{#AppProgId}"; ValueType: string; ValueName: ""; ValueData: "ABC notation tune"; Flags: uninsdeletekey; Tasks: fileassoc
Root: HKA; Subkey: "Software\Classes\{#AppProgId}\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\abc-file.ico"; Tasks: fileassoc
Root: HKA; Subkey: "Software\Classes\{#AppProgId}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""; Tasks: fileassoc
; Offer it under "Open with" for .abc.
Root: HKA; Subkey: "Software\Classes\.abc\OpenWithProgids"; ValueType: string; ValueName: "{#AppProgId}"; ValueData: ""; Flags: uninsdeletevalue; Tasks: fileassoc
; This app exists for .abc files, so it also becomes the handler when none is registered yet.
; An existing handler is never replaced (Windows keeps the user's own choice in UserChoice anyway).
Root: HKA; Subkey: "Software\Classes\.abc"; ValueType: string; ValueName: ""; ValueData: "{#AppProgId}"; Flags: uninsdeletevalue; Tasks: fileassoc; Check: AbcHandlerIsFreeOrOurs
; Application registration (friendly name in "Open with" + "Default apps" settings).
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "{#AppName}"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\abc-file.ico"
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\SupportedTypes"; ValueType: string; ValueName: ".abc"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\{#AppExe}\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
; App Paths: lets users run "WildcatABC tune.abc" from Win+R.
Root: HKA; Subkey: "Software\Microsoft\Windows\CurrentVersion\App Paths\{#AppExe}"; ValueType: string; ValueName: ""; ValueData: "{app}\{#AppExe}"; Flags: uninsdeletekey

[Run]
Filename: "{app}\{#AppExe}"; Parameters: """{app}\samples\03-tunebook.abc"""; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
// The app renders with Microsoft Edge WebView2 (preinstalled on Windows 11, usually on Windows 10).
function WebView2Installed(): Boolean;
var
  Version: String;
begin
  Result :=
    (RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0')) or
    (RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0'));
end;

// True when no program is registered for .abc (merged HKCR view), or when it is already us
// (so a reinstall or upgrade re-records the value for the uninstaller).
function AbcHandlerIsFreeOrOurs(): Boolean;
var
  Current: String;
begin
  if not RegQueryStringValue(HKCR, '.abc', '', Current) then
    Current := '';
  Result := (Current = '') or (CompareText(Current, '{#AppProgId}') = 0);
end;

function InitializeSetup(): Boolean;
var
  ErrCode: Integer;
begin
  Result := True;
  if not WebView2Installed() then
  begin
    if MsgBox('Wildcat ABC Notation requires the Microsoft Edge WebView2 Runtime, which was not found.' + #13#10#13#10 +
              'Open the download page now? (Setup will continue; install the runtime before launching the app.)',
              mbConfirmation, MB_YESNO) = IDYES then
      ShellExec('open', 'https://developer.microsoft.com/microsoft-edge/webview2/', '', '', SW_SHOWNORMAL, ewNoWait, ErrCode);
  end;
end;
