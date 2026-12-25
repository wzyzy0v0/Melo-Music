; Melo Desktop Music Player - Inno Setup 6 Script
; Supports Win11 light/dark adaptive native modern wizard + VS Code-style dual install mode.

#ifndef MyAppVersion
  #define MyAppVersion "1.3.0"
#endif

#define MyAppName "Melo"
#define MyAppPublisher "Melo"
#define MyAppURL "https://github.com/wzyzy0v0/Melo-Music"
#define MyAppExeName "Melo.exe"
#define MyAppId "{{8F6D3C5B-4B9E-4F2A-9D82-7A1E3B5C9012}"

[Setup]
AppId={#MyAppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={autopf}\{#MyAppName}
UsePreviousAppDir=yes
UsePreviousGroup=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
DisableWelcomePage=no
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog commandline
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2/ultra64
SolidCompression=yes
LicenseFile=license.txt
SetupIconFile=..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\Melo.ico
UninstallDisplayName={#MyAppName}
OutputDir=..\dist-release
OutputBaseFilename=Melo-Setup-{#MyAppVersion}-x64
AppMutex=Local\MeloMusicSingleInstanceMutex
CloseApplications=yes
CloseApplicationsFilter=Melo.exe
RestartApplications=no
WizardImageStretch=yes
VersionInfoVersion={#MyAppVersion}.0
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} 安装程序
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}

#ifdef UseModernWin11
WizardStyle=modern dynamic windows11 hidebevels
WizardImageFile=assets\wizard-side-light.png
WizardImageFileDynamicDark=assets\wizard-side-dark.png
WizardSmallImageFile=assets\wizard-small-light.png
WizardSmallImageFileDynamicDark=assets\wizard-small-dark.png
#else
  #ifdef UseDynamicDark
WizardStyle=modern dynamic
WizardImageFile=assets\wizard-side-light-200.bmp
WizardImageFileDynamicDark=assets\wizard-side-dark-200.bmp
WizardSmallImageFile=assets\wizard-small-light.bmp
WizardSmallImageFileDynamicDark=assets\wizard-small-dark.bmp
  #else
WizardStyle=modern
WizardImageFile=assets\wizard-side-light-200.bmp
WizardSmallImageFile=assets\wizard-small-light.bmp
  #endif
#endif

[Languages]
Name: "chinesesimplified"; MessagesFile: "languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "stage\Melo.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "stage\Melo.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "stage\runtime\node.exe"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "stage\sidecar\index.cjs"; DestDir: "{app}\sidecar"; Flags: ignoreversion
Source: "stage\sidecar\security.mjs"; DestDir: "{app}\sidecar"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\Melo.ico"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\Melo.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\sidecar"
Type: files; Name: "{app}\Melo.ico"
Type: dirifempty; Name: "{app}"

[Code]
const
  WebView2Guid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2Url = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';

function HasWebView2Key(const RootKey: Integer; const SubKey: String): Boolean;
var
  Ver: String;
begin
  Result := RegQueryStringValue(RootKey, SubKey, 'pv', Ver) and (Trim(Ver) <> '') and (Ver <> '0.0.0.0');
end;

function IsWebView2Installed(): Boolean;
var
  Key64, Key32: String;
begin
  Key64 := 'SOFTWARE\Microsoft\EdgeUpdate\Clients\' + WebView2Guid;
  Key32 := 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\' + WebView2Guid;
  Result :=
    HasWebView2Key(HKLM64, Key64) or
    HasWebView2Key(HKLM32, Key32) or
    HasWebView2Key(HKCU, Key64) or
    HasWebView2Key(HKCU, Key32);
end;

function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
begin
  Result := True;
  if (not WizardSilent) and (not IsWebView2Installed()) then
  begin
    if MsgBox(
      '检测到当前系统未安装 Microsoft Edge WebView2 运行时，Melo 需要该组件才能显示界面。' + #13#10 + #13#10 +
      '是否立即打开微软官方下载页面？' + #13#10 +
      '（点击「否」可先继续安装 Melo，稍后再安装 WebView2）',
      mbConfirmation, MB_YESNO
    ) = IDYES then
    begin
      ShellExec('open', WebView2Url, '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
    end;
  end;
end;

procedure StopMeloNodeSidecar();
var
  AppDir, Script: String;
  ResultCode: Integer;
begin
  AppDir := ExpandConstant('{app}');
  if (AppDir = '') or (not DirExists(AppDir)) then
    Exit;

  { Escape single quotes for PowerShell literal string }
  StringChangeEx(AppDir, '''', '''''', True);
  Script :=
    '$target = [System.IO.Path]::GetFullPath(''' + AppDir + '\runtime\node.exe'');' +
    'Get-CimInstance Win32_Process -Filter "Name=''node.exe''" -ErrorAction SilentlyContinue | ' +
    'Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $target) } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  Exec(
    ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' + Script + '"',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopMeloNodeSidecar();
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopMeloNodeSidecar();
  Result := True;
end;
