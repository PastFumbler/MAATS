<#
Installs Planeteer - MAATS for the current Windows user. No administrator needed.

Started by Install.cmd in the folder extracted from MAATS-windows-x64.zip. It
copies that folder to %LOCALAPPDATA%\Programs\Planeteer-MAATS, adds a Start menu
entry (and, if wanted, a desktop shortcut) and an entry in Windows' Settings >
Apps for uninstalling. The data folder (%LOCALAPPDATA%\MAATS: maps, settings,
keys, place lists) is never part of the program and is never touched.

A copy installed before the rename (0.2.x, "Planitir - MAATS" in a folder named
Planitir-MAATS beside the target) is replaced: once the new copy is in place,
the old folder, its Start menu entry, desktop shortcut and entry in Settings >
Apps are removed (only those that open or name that folder), and it says so.

Every place it writes can be passed in, so that tests run it against a scratch
folder and a throwaway registry key. The -*Answer parameters stand for what
the user would type; -Quiet never waits for a key; -ShowStart says how the app
would be started instead of starting it.

Started over an older version, the app is told which one it replaced
(--updated-from), so that its What's new lists every version since. The copy and the swap are
done by app\engine\updater.py (the same code as the Update button), run by
this folder's own Python (-Python: the tests give another).

The text is plain ASCII on purpose: Windows PowerShell 5.1 reads a script
without a byte-order mark in the PC's own code page.
#>
param(
    [string]$Target = (Join-Path $env:LOCALAPPDATA 'Programs\Planeteer-MAATS'),
    [string]$StartMenu = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    [string]$Desktop = [Environment]::GetFolderPath('Desktop'),
    [string]$RegistryKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Planeteer-MAATS',
    [string]$DataFolder = $(if ($env:MAATS_HOME) { $env:MAATS_HOME } else { Join-Path $env:LOCALAPPDATA 'MAATS' }),
    [string[]]$WebView2Keys = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'),
    [string]$Python = (Join-Path $PSScriptRoot 'runtime\python.exe'),
    [string]$DesktopAnswer,
    [string]$StartAnswer,
    [string]$OlderAnswer,
    [switch]$Quiet,
    [switch]$ShowStart
)

$ErrorActionPreference = 'Stop'
$AppName = 'Planeteer - MAATS'
$FormerAppName = 'Planitir - MAATS'     # the name before the rename of 6 December 2026 (0.2.x)
$FormerFolderName = 'Planitir-MAATS'
$Source = $PSScriptRoot
$WebView2Page = 'https://developer.microsoft.com/microsoft-edge/webview2/consumer/'
$ProjectPage = 'https://github.com/PastFumbler/MAATS'

function Say([string]$Text) { Write-Host $Text }

function Wait-Enter([string]$Text) {
    if ($Quiet) { Say $Text; return }
    [void](Read-Host $Text)
}

function Read-YesNo([string]$Question, [string]$Given, [bool]$Default) {
    # Y or N; Enter alone gives the default. $Given stands for a typed answer.
    if ($Given) { $answer = $Given; Say "$Question $Given" }
    elseif ($Quiet) { Say "$Question $(if ($Default) { 'Y' } else { 'N' })"; return $Default }
    else { $answer = Read-Host $Question }
    $answer = "$answer".Trim()
    if ($answer -eq '') { return $Default }
    return $answer.Substring(0, 1).ToUpperInvariant() -eq 'Y'
}

function Stop-Install([string]$Text, [int]$Code) {
    Say $Text
    Wait-Enter 'Press Enter to close this window'
    exit $Code
}

function Get-FullPath([string]$Path) {
    return [IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-Within([string]$Inner, [string]$Outer) {
    # True when $Inner is $Outer or a folder inside it.
    $inner = (Get-FullPath $Inner) + '\'
    $outer = (Get-FullPath $Outer) + '\'
    return $inner.StartsWith($outer, [StringComparison]::OrdinalIgnoreCase)
}

function Read-Version([string]$Folder) {
    $file = Join-Path $Folder 'release.json'
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $null }
    try { $info = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json } catch { return $null }
    if ("$($info.version)" -match '^\d{1,4}\.\d{1,4}\.\d{1,4}$') { return [version]"$($info.version)" }
    return $null
}

function Find-WebView2 {
    foreach ($key in $WebView2Keys) {
        try { $pv = (Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction Stop).pv } catch { continue }
        if ("$pv" -match '^\d+\.\d+\.\d+\.\d+$' -and "$pv" -ne '0.0.0.0') { return "$pv" }
    }
    return $null
}

function Get-AppProcesses([string]$Folder) {
    $prefix = (Get-FullPath $Folder) + '\'
    return @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        try { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } catch { $false }
    })
}

function Test-OtherLink([string]$Path, [string]$Program) {
    # True when a shortcut of this name is there and opens something outside
    # $Program (for example a copy of the app set up by hand): never replaced.
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try {
        $points = (New-Object -ComObject WScript.Shell).CreateShortcut($Path).TargetPath
        return -not ($points -and (Test-Within $points $Program))
    } catch { return $true }
}

function Test-LinkInto([string]$Path, [string[]]$Folders) {
    # True only for a shortcut that opens something inside one of $Folders.
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try {
        $points = (New-Object -ComObject WScript.Shell).CreateShortcut($Path).TargetPath
        if (-not $points) { return $false }
        foreach ($folder in $Folders) { if ($folder -and (Test-Within $points $folder)) { return $true } }
    } catch { }
    return $false
}

function Get-EntryLocation([string]$Key) {
    try { return "$((Get-ItemProperty -LiteralPath $Key -Name InstallLocation -ErrorAction Stop).InstallLocation)" }
    catch { return $null }
}

function New-Shortcut([string]$Path, [string]$Program) {
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($Path)
    $link.TargetPath = Join-Path $Program 'runtime\Planeteer-MAATS.exe'
    $link.Arguments = '"' + (Join-Path $Program 'app\run.py') + '"'
    $link.WorkingDirectory = $Program
    $link.IconLocation = (Join-Path $Program 'app\planeteer.ico') + ',0'
    $link.Description = "$AppName - a live tracker of ships and planes"
    $link.Save()
}

# Anything unexpected still ends in a plain sentence and a window that stays open.
trap {
    Say "Install stopped because of an error it did not expect: $($_.Exception.Message)"
    Wait-Enter 'Press Enter to close this window'
    exit 1
}

# 1. Started from the extracted folder, not from inside the zip.
$NewVersion = Read-Version $Source
if (-not (Test-Path -LiteralPath (Join-Path $Source 'runtime') -PathType Container) -or $null -eq $NewVersion) {
    Stop-Install 'Please extract the zip first: right-click it, Extract All. Then double-click Install in the extracted folder.' 1
}
$Target = Get-FullPath $Target
$DataFolder = Get-FullPath $DataFolder
# A copy installed before the rename, beside the target: replaced by this install.
$Former = $null
if ((Split-Path -Leaf $Target) -eq 'Planeteer-MAATS') {
    $candidate = Join-Path (Split-Path -Parent $Target) $FormerFolderName
    if ($null -ne (Read-Version $candidate) -and -not (Test-Within $DataFolder $candidate) -and
        -not (Test-Within $candidate $DataFolder) -and -not (Test-Within $Source $candidate)) { $Former = $candidate }
}
$FormerRegistryKey = $null
if ((Split-Path -Leaf $RegistryKey) -eq 'Planeteer-MAATS') {
    $FormerRegistryKey = Join-Path (Split-Path -Parent $RegistryKey) $FormerFolderName
}
Say "$AppName $($NewVersion): installing for you (no administrator needed)."

# 2. 64-bit Windows and Microsoft's WebView2.
if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install "$AppName needs 64-bit Windows." 1 }
Say '  Checking Windows ... 64-bit, fine.'
$webview2 = Find-WebView2
if (-not $webview2) {
    Say "$AppName needs Microsoft's WebView2, a free part of Windows that shows web pages inside apps."
    Say 'It is missing on this PC.'
    Wait-Enter "Press Enter to open Microsoft's download page; install it, then run Install again"
    if (-not $Quiet) { Start-Process $WebView2Page }
    exit 2
}
Say "  Checking Microsoft WebView2 ... found (version $($webview2.Split('.')[0]))."

# The program folder and the data folder never hold each other.
if ((Test-Within $DataFolder $Target) -or (Test-Within $Target $DataFolder) -or (Test-Within $Target $Source) -or (Test-Within $Source $Target)) {
    Stop-Install "Cannot install into $Target`: it overlaps the data folder or this folder." 1
}

# 3. Installed already? Then the app must be closed, and an older zip asks first.
$OldVersion = Read-Version $Target
if ((Test-Path -LiteralPath $Target) -and $null -eq $OldVersion) {
    $files = @(Get-ChildItem -LiteralPath $Target -Recurse -Force -File -ErrorAction SilentlyContinue)
    if ((Test-Path -LiteralPath $Target -PathType Container) -and $files.Count -eq 0) {
        # An empty folder, left by an uninstall that could not remove the folder itself.
        try { Remove-Item -LiteralPath $Target -Recurse -Force }
        catch { Stop-Install "Something is still using $Target (a window open in it?). Close it, then run Install again. Nothing was changed." 1 }
    } else {
        Stop-Install "$Target exists but does not hold $AppName. Move or delete that folder if you do not need it, then run Install again. Nothing was changed." 1
    }
}
if ($null -eq $OldVersion -and $Former) { $OldVersion = Read-Version $Former }
if ($null -ne $OldVersion) {
    while ((Get-AppProcesses $Target).Count -gt 0 -or ($Former -and (Get-AppProcesses $Former).Count -gt 0)) {
        if ($Quiet) { Stop-Install "$AppName is open. Close it, then run Install again." 3 }
        [void](Read-Host "$AppName is open. Close it, then press Enter")
    }
    if ($NewVersion -lt $OldVersion) {
        $older = Read-YesNo "This zip is older ($NewVersion) than the installed version ($OldVersion). Install it anyway? (Y/N)" $OlderAnswer $false
        if (-not $older) { Stop-Install 'Nothing was changed.' 0 }
    }
}

# 4. The copy and the swap are done by the swap code the Update button uses
#    (app\engine\updater.py), run by this folder's own Python: the copy goes beside
#    the old folder first (.new), then the folders are renamed, so a failed copy or a
#    folder in use changes nothing. Leftover .new, .old, .removing and .failed folders
#    are removed first.
$Updater = Join-Path $Source 'app\engine\updater.py'
if (-not (Test-Path -LiteralPath $Updater -PathType Leaf) -or -not (Test-Path -LiteralPath $Python -PathType Leaf)) {
    Stop-Install 'This folder is not a whole copy of the zip. Extract the zip again, then run Install again.' 1
}
Write-Host -NoNewline "  Copying the program to $Target ... "
# The updater writes UTF-8 (a folder name may hold any letter); read it as such.
$consoleEncoding = [Console]::OutputEncoding
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
try {
    $said = (& $Python -I $Updater install --from $Source --to $Target --data $DataFolder | Out-String).Trim()
    $copied = $LASTEXITCODE -eq 0
} finally {
    try { [Console]::OutputEncoding = $consoleEncoding } catch { }
}
if (-not $copied) {
    if (-not $said) { $said = 'The copy did not finish. Nothing was changed.' }
    Stop-Install "stopped.`n$said" 1
}
Say 'done.'

# 5. The copied files lose the "from the internet" mark, so Windows does not ask again.
Get-ChildItem -LiteralPath $Target -Recurse -File | Unblock-File

# 6. Start menu entry, the desktop shortcut if wanted, the entry in Settings > Apps.
Write-Host -NoNewline '  Start menu entry ... '
$menuLink = Join-Path $StartMenu "$AppName.lnk"
if (Test-OtherLink $menuLink $Target) {
    Say "left alone: a Start menu entry named '$AppName' already opens something else."
} else {
    if (-not (Test-Path -LiteralPath $StartMenu)) { [void](New-Item -ItemType Directory -Path $StartMenu) }
    New-Shortcut $menuLink $Target
    Say 'done.'
}

$bytes = (Get-ChildItem -LiteralPath $Target -Recurse -File | Measure-Object -Property Length -Sum).Sum
$uninstall = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Target 'uninstall.ps1') + '"'
if (-not (Test-Path -LiteralPath $RegistryKey)) { [void](New-Item -Path $RegistryKey -Force) }
$values = [ordered]@{
    DisplayName = $AppName; DisplayVersion = "$NewVersion"; Publisher = 'PastFumbler'
    InstallLocation = $Target; DisplayIcon = (Join-Path $Target 'app\planeteer.ico')
    URLInfoAbout = $ProjectPage; UninstallString = $uninstall
}
foreach ($name in $values.Keys) {
    [void](New-ItemProperty -LiteralPath $RegistryKey -Name $name -Value $values[$name] -PropertyType String -Force)
}
[void](New-ItemProperty -LiteralPath $RegistryKey -Name EstimatedSize -Value ([int][Math]::Ceiling($bytes / 1KB)) -PropertyType DWord -Force)
[void](New-ItemProperty -LiteralPath $RegistryKey -Name NoModify -Value 1 -PropertyType DWord -Force)
[void](New-ItemProperty -LiteralPath $RegistryKey -Name NoRepair -Value 1 -PropertyType DWord -Force)

# The copy from before the rename: its shortcuts (only those that open it, or this
# folder), its entry in Settings > Apps (only one naming it, or this folder) and the
# folder itself, with what an update left beside it.
$formerLinks = @()
foreach ($link in @((Join-Path $StartMenu "$FormerAppName.lnk"), (Join-Path $Desktop "$FormerAppName.lnk"))) {
    if (Test-LinkInto $link @($Target, $Former)) { Remove-Item -LiteralPath $link -Force; $formerLinks += $link }
}
$formerEntry = $false
if ($FormerRegistryKey -and (Test-Path -LiteralPath $FormerRegistryKey)) {
    $location = Get-EntryLocation $FormerRegistryKey
    if ($location -and ((Test-Within $location $Target) -or ($Former -and (Test-Within $location $Former)))) {
        Remove-Item -LiteralPath $FormerRegistryKey -Recurse -Force
        $formerEntry = $true
    }
}
if ($Former) {
    $left = @()
    foreach ($folder in @($Former, "$Former.new", "$Former.ready", "$Former.old", "$Former.failed", "$Former.update")) {
        if (-not (Test-Path -LiteralPath $folder)) { continue }
        if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        try { Remove-Item -LiteralPath $folder -Recurse -Force } catch { $left += $folder }
    }
    Say "  The copy from before the rename ($FormerAppName, $Former) was replaced by this one."
    if ($left.Count -gt 0) { Say "  A few of its files were still in use. You can delete $($left -join ' and ') later." }
}
if ($formerLinks.Count -gt 0) { Say "  Removed the old shortcuts: $($formerLinks -join ', ')." }
if ($formerEntry) { Say "  Settings > Apps: the old entry '$FormerAppName' is replaced by '$AppName'." }

if (Read-YesNo 'Put a shortcut on the desktop too? (Y/N, Enter = Y)' $DesktopAnswer $true) {
    $deskLink = Join-Path $Desktop "$AppName.lnk"
    if (Test-OtherLink $deskLink $Target) {
        Say "  The desktop already has a shortcut named '$AppName' that opens something else. It was left as it is."
    } else {
        if (-not (Test-Path -LiteralPath $Desktop)) { [void](New-Item -ItemType Directory -Path $Desktop) }
        New-Shortcut $deskLink $Target
        Say "  Desktop shortcut ... done ($deskLink)."
    }
}

if ($null -ne $OldVersion -and $OldVersion -ne $NewVersion) { Say "Replaced version $OldVersion with $NewVersion." }
elseif ($null -ne $OldVersion) { Say "Installed version $NewVersion again." }
Say "Your maps, settings and keys are in $DataFolder (not touched)."
Say 'You can delete the zip and the extracted folder now.'

# 7. Offer to start it. Over an older version: which one it replaced, for What's new.
if (Read-YesNo "Start $AppName now? (Y/N)" $StartAnswer $true) {
    $arguments = @('"' + (Join-Path $Target 'app\run.py') + '"')
    if ($null -ne $OldVersion -and $OldVersion -lt $NewVersion) { $arguments += @('--updated-from', "$OldVersion") }
    if ($ShowStart) { Say "Start: $($arguments -join ' ')" }
    else {
        Start-Process -FilePath (Join-Path $Target 'runtime\Planeteer-MAATS.exe') `
            -ArgumentList $arguments -WorkingDirectory $Target
    }
}
exit 0
