<#
Removes Planeteer - MAATS for the current Windows user: the program folder, the
Start menu entry, the desktop shortcut and the entry in Settings > Apps.

Windows starts it from Settings > Apps > Installed apps > Planeteer - MAATS >
Uninstall. The data folder (%LOCALAPPDATA%\MAATS: maps, settings, keys) is
kept unless the user types YES when asked.

Whichever name the copy was installed under, it is removed: the shortcuts named
"Planeteer - MAATS" or "Planitir - MAATS" (the name before the rename of 6
December 2026) that open the program folder, and the entry in Settings > Apps
under either name that names it.

Every place it touches can be passed in, so that tests run it against a
scratch folder and a throwaway registry key. -DataAnswer stands for what the
user would type; -Quiet never waits for a key. Plain ASCII on purpose (see
install.ps1).
#>
param(
    [string]$Target = (Split-Path -Parent $PSCommandPath),
    [string]$StartMenu = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    [string]$Desktop = [Environment]::GetFolderPath('Desktop'),
    [string]$RegistryKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Planeteer-MAATS',
    [string]$DataFolder = $(if ($env:MAATS_HOME) { $env:MAATS_HOME } else { Join-Path $env:LOCALAPPDATA 'MAATS' }),
    [string]$DataAnswer,
    [switch]$Quiet,
    [switch]$FromTemp
)

$ErrorActionPreference = 'Stop'
$AppName = 'Planeteer - MAATS'
$FormerAppName = 'Planitir - MAATS'     # the name before the rename (0.2.x)
$FormerFolderName = 'Planitir-MAATS'

function Say([string]$Text) { Write-Host $Text }

function Wait-Enter([string]$Text) {
    if ($Quiet) { Say $Text; return }
    [void](Read-Host $Text)
}

function Get-FullPath([string]$Path) {
    return [IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-Within([string]$Inner, [string]$Outer) {
    $inner = (Get-FullPath $Inner) + '\'
    $outer = (Get-FullPath $Outer) + '\'
    return $inner.StartsWith($outer, [StringComparison]::OrdinalIgnoreCase)
}

function Get-AppProcesses([string]$Folder) {
    $prefix = (Get-FullPath $Folder) + '\'
    return @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        try { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } catch { $false }
    })
}

function Move-Folder([string]$From, [string]$ToName) {
    # Renames a folder, trying for a few seconds: a window or helper that is
    # just closing can hold it a moment. False when it stays in use.
    for ($try = 1; ; $try++) {
        try { Rename-Item -LiteralPath $From -NewName $ToName; return $true }
        catch { if ($try -ge 5) { return $false }; Start-Sleep -Seconds 1 }
    }
}

function Test-OurLink([string]$Path, [string]$Program) {
    # True only for a shortcut that opens something inside $Program: one of the
    # same name that opens something else (set up by hand) is never removed.
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try {
        $points = (New-Object -ComObject WScript.Shell).CreateShortcut($Path).TargetPath
        return [bool]($points -and (Test-Within $points $Program))
    } catch { return $false }
}

function Test-OurEntry([string]$Key, [string]$Program, [bool]$Given) {
    # True for the entry in Settings > Apps of $Program. The key this script was
    # given (or its default) goes when it names no folder at all, as before.
    if (-not (Test-Path -LiteralPath $Key)) { return $false }
    try { $location = "$((Get-ItemProperty -LiteralPath $Key -Name InstallLocation -ErrorAction Stop).InstallLocation)" }
    catch { $location = '' }
    if (-not $location) { return $Given }
    return ((Get-FullPath $location) -eq (Get-FullPath $Program))
}

function Format-Size([double]$Bytes) {
    if ($Bytes -ge 1GB) { return ('{0:0.0} GB' -f ($Bytes / 1GB)) }
    if ($Bytes -ge 1MB) { return ('{0:0} MB' -f ($Bytes / 1MB)) }
    return ('{0:0} KB' -f [Math]::Ceiling($Bytes / 1KB))
}

$Target = Get-FullPath $Target
$DataFolder = Get-FullPath $DataFolder

# Anything unexpected still ends in a plain sentence and a window that stays open.
trap {
    Say "Uninstall stopped because of an error it did not expect: $($_.Exception.Message)"
    Wait-Enter 'Press Enter to close this window'
    exit 1
}

# A folder cannot be removed while the script running inside it is the
# current folder: run from a copy in the temporary folder instead. Set-Location
# alone does not move the program's own current folder, so that is set too.
if (-not $FromTemp -and (Test-Within $PSCommandPath $Target)) {
    $copy = Join-Path $env:TEMP ('maats-uninstall-' + [Guid]::NewGuid().ToString('N') + '.ps1')
    Copy-Item -LiteralPath $PSCommandPath -Destination $copy
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $copy, '-FromTemp',
        '-Target', $Target, '-StartMenu', $StartMenu, '-Desktop', $Desktop,
        '-RegistryKey', $RegistryKey, '-DataFolder', $DataFolder)
    if ($PSBoundParameters.ContainsKey('DataAnswer')) { $arguments += @('-DataAnswer', $DataAnswer) }
    if ($Quiet) { $arguments += '-Quiet' }
    Set-Location -LiteralPath $env:TEMP
    [Environment]::CurrentDirectory = $env:TEMP
    $child = Start-Process -FilePath 'powershell.exe' -ArgumentList ($arguments | ForEach-Object {
        if ($_ -eq '' -or $_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -WorkingDirectory $env:TEMP `
        -NoNewWindow -Wait -PassThru
    Remove-Item -LiteralPath $copy -Force -ErrorAction SilentlyContinue
    exit $child.ExitCode
}
Set-Location -LiteralPath ([IO.Path]::GetTempPath())
[Environment]::CurrentDirectory = [IO.Path]::GetTempPath()

# Only ever removes a folder that holds this program, never one of the user's.
$release = Join-Path $Target 'release.json'
if (-not (Test-Path -LiteralPath $release -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $Target 'runtime') -PathType Container) -or
    -not (Test-Path -LiteralPath (Join-Path $Target 'app') -PathType Container)) {
    Say "$Target does not hold $AppName. Nothing was removed."
    Wait-Enter 'Press Enter to close this window'
    exit 1
}
if ((Test-Within $DataFolder $Target) -or (Test-Within $Target $DataFolder)) {
    Say "$Target overlaps the data folder $DataFolder. Nothing was removed."
    Wait-Enter 'Press Enter to close this window'
    exit 1
}
try { $version = (Get-Content -LiteralPath $release -Raw | ConvertFrom-Json).version } catch { $version = '' }

while ((Get-AppProcesses $Target).Count -gt 0) {
    if ($Quiet) { Say "$AppName is open. Close it, then uninstall again."; exit 3 }
    [void](Read-Host "$AppName is open. Close it, then press Enter")
}

Say "Removing $AppName $version (program, Start menu entry, desktop shortcut)."
# The program folder is first moved aside. While something still uses it that
# fails at once and changes nothing, so the Start menu entry, the entry in
# Settings > Apps and this uninstaller all stay, and uninstalling again works.
$Aside = "$Target.removing"
$stuck = $null
if (Test-Path -LiteralPath $Aside) {
    try { Remove-Item -LiteralPath $Aside -Recurse -Force } catch { $stuck = $Aside }
}
if (-not $stuck -and -not (Move-Folder $Target (Split-Path -Leaf $Aside))) { $stuck = $Target }
if ($stuck) {
    Say "Something is still using $stuck (a window open in it?). Close it, then uninstall again. Nothing was removed."
    Wait-Enter 'Press Enter to close this window'
    exit 1
}
foreach ($name in @($AppName, $FormerAppName)) {
    foreach ($link in @((Join-Path $StartMenu "$name.lnk"), (Join-Path $Desktop "$name.lnk"))) {
        if (Test-OurLink $link $Target) { Remove-Item -LiteralPath $link -Force }
        elseif (Test-Path -LiteralPath $link) { Say "  Left $link as it is: it opens something else." }
    }
}
# The entry under either name (a copy from before the rename has the former one).
$keys = @($RegistryKey)
if (@('Planeteer-MAATS', $FormerFolderName) -contains (Split-Path -Leaf $RegistryKey)) {
    $keys = @((Join-Path (Split-Path -Parent $RegistryKey) 'Planeteer-MAATS'),
              (Join-Path (Split-Path -Parent $RegistryKey) $FormerFolderName))
}
foreach ($key in $keys) {
    if (Test-OurEntry $key $Target ($key -eq $RegistryKey)) { Remove-Item -LiteralPath $key -Recurse -Force }
    elseif (Test-Path -LiteralPath $key) { Say "  Left the entry $(Split-Path -Leaf $key) in Settings > Apps as it is: it names another folder." }
}
# What an update left beside the program folder (the download, a copy that did
# not start...), and the copy of the updater in the temporary folder that its
# result.json names: only a maats-updater-* folder directly in that folder.
$helper = $null
try {
    $named = (Get-Content -LiteralPath "$Target.update\result.json" -Raw -Encoding UTF8 | ConvertFrom-Json).helper
    if ($named -and ((Split-Path -Leaf $named) -like 'maats-updater-*') -and
        ((Get-FullPath (Split-Path -Parent $named)) -eq (Get-FullPath ([IO.Path]::GetTempPath())))) { $helper = $named }
} catch { $helper = $null }
$left = @()
$folders = @($Aside, "$Target.new", "$Target.ready", "$Target.old", "$Target.failed", "$Target.update", $helper)
# A copy moved to the new name by its update: what that update left beside the former folder.
$former = Join-Path (Split-Path -Parent $Target) $FormerFolderName
if ((Split-Path -Leaf $Target) -eq 'Planeteer-MAATS' -and -not (Test-Path -LiteralPath $former)) {
    $folders += @("$former.new", "$former.ready", "$former.old", "$former.failed", "$former.update")
}
foreach ($folder in $folders) {
    if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { continue }
    # Never through a link: only the link itself would be ours.
    if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    try { Remove-Item -LiteralPath $folder -Recurse -Force } catch { $left += $folder }
}
if ($left.Count -gt 0) {
    Say "The program is removed, but a few of its files were still in use. You can delete $($left -join ' and ') later."
} else {
    Say 'The program is removed.'
}

if ((Test-Path -LiteralPath $DataFolder -PathType Container) -and
    $DataFolder -ne [IO.Path]::GetPathRoot($DataFolder).TrimEnd('\')) {
    $bytes = (Get-ChildItem -LiteralPath $DataFolder -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    Say "Your maps, settings and keys are in $DataFolder ($(Format-Size ([double]$bytes)))."
    $question = 'Delete them too? Type YES to delete them, or just press Enter to keep them'
    if ($PSBoundParameters.ContainsKey('DataAnswer')) { $answer = $DataAnswer; Say "$($question): $answer" }
    elseif ($Quiet) { $answer = ''; Say "$($question):" }
    else { $answer = Read-Host $question }
    if ("$answer".Trim() -ceq 'YES') {
        Remove-Item -LiteralPath $DataFolder -Recurse -Force
        Say 'Your maps, settings and keys are deleted.'
    } else {
        Say 'Your maps, settings and keys are kept.'
    }
}
Wait-Enter 'Done. Press Enter to close this window'
exit 0
