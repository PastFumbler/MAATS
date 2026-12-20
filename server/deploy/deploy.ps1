# MAATS: the owner's PC side of the maps server (docs/SERVER.md, "The install kit" and "Shipping a new version").
#
#   powershell -File server\deploy\deploy.ps1 check                  the private settings are complete (no network)
#   powershell -File server\deploy\deploy.ps1 install [-Commit <rev>] the kit, as root (once, and after kit changes)
#   powershell -File server\deploy\deploy.ps1 ship [-Commit <rev>]    a release, as the deploy user
#   powershell -File server\deploy\deploy.ps1 fetch-maps -Maps all    start the map job (satellite, street or all)
#   powershell -File server\deploy\deploy.ps1 stop-maps               stop it (without -Maps: whichever runs)
#   powershell -File server\deploy\deploy.ps1 status                  the service, the map job's lines and /health
#   powershell -File server\deploy\deploy.ps1 web-address [-Remove]   MAATS's web address file, as root
#   Add -DryRun to see the commands without running any of them.
#
# The server's address, the key and the web address come only from the owner's private settings file,
# %USERPROFILE%\.maats-server\server.json, which this script reads and never writes:
#   {"host": "<the server's address>", "key": "<full path of the MAATS deploy key>",
#    "root_key": "<full path of the MAATS root key>",
#    "web_host": "maats.<name>", "team_hosts": ["<the team site's names>"]}
# "key" logs in as the deploy user only; "root_key" (a different key) as root, for install and web-address
# only. Without "root_key" the deploy key is used for root too, with a warning: then a stolen deploy key would
# reach root, so the owner removes root's MAATS line between installs (docs/SERVER.md, "The install kit").
# The server's host key must already be in %USERPROFILE%\.maats-server\known_hosts (the owner checks its
# fingerprint first). Every ssh and scp uses only a MAATS key and only that known_hosts file, never an agent,
# the PC's own SSH settings or its known hosts, and never asks for anything. A failed login stops at once.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('check', 'install', 'ship', 'fetch-maps', 'stop-maps', 'status', 'web-address')]
    [string]$Action,
    [string]$Commit = 'HEAD',
    [ValidateSet('satellite', 'street', 'all')]
    [string]$Maps = 'all',
    [switch]$Remove,
    [switch]$DryRun,
    [string]$SettingsFile = '',
    [string]$Python = 'python'
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

if (-not $SettingsFile) { $SettingsFile = Join-Path (Join-Path $env:USERPROFILE '.maats-server') 'server.json' }
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

function Stop-WithWords([string]$Words) {
    Write-Output "FAILED: $Words"
    exit 1
}

# A file's SHA-256 by .NET itself. Not Get-FileHash: that comes from a module, and a Windows PowerShell started
# from PowerShell 7 inherits PowerShell 7's module path and may not find it (the online test machine does that).
function Get-Sha256([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try { return [System.BitConverter]::ToString($sha.ComputeHash($stream)) }
    finally { $stream.Dispose(); $sha.Dispose() }
}

function Read-Settings {
    if (-not (Test-Path -LiteralPath $SettingsFile -PathType Leaf)) {
        Stop-WithWords 'the private settings file is not there (%USERPROFILE%\.maats-server\server.json); the owner makes it'
    }
    try {
        $raw = Get-Content -LiteralPath $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        Stop-WithWords 'the private settings file is not valid JSON'
    }
    foreach ($name in @('host', 'key')) {
        if (-not ($raw.PSObject.Properties.Name -contains $name) -or -not $raw.$name) {
            Stop-WithWords "the private settings file has no `"$name`""
        }
    }
    if ($raw.host -notmatch '^[A-Za-z0-9.:-]{1,253}$') { Stop-WithWords 'the server address in the private settings is not a plain address' }
    $folder = Split-Path -Parent $SettingsFile
    $known = Join-Path $folder 'known_hosts'
    if (-not (Test-Path -LiteralPath $raw.key -PathType Leaf)) { Stop-WithWords 'the MAATS key file named in the private settings is not there' }
    if (-not (Test-Path -LiteralPath $known -PathType Leaf)) {
        Stop-WithWords 'the server''s host key is not in .maats-server\known_hosts yet; the owner checks its fingerprint and writes it there first'
    }
    $rootKey = [string]$raw.key
    $ownRoot = $false
    if ($raw.PSObject.Properties.Name -contains 'root_key' -and $raw.root_key) {
        $rootKey = [string]$raw.root_key
        $ownRoot = $true
        if (-not (Test-Path -LiteralPath $rootKey -PathType Leaf)) { Stop-WithWords 'the MAATS root key file named in the private settings is not there' }
        $same = ((Resolve-Path -LiteralPath $rootKey).Path -eq (Resolve-Path -LiteralPath $raw.key).Path)
        if (-not $same) {
            $same = ((Get-Sha256 (Resolve-Path -LiteralPath $rootKey).Path) -eq (Get-Sha256 (Resolve-Path -LiteralPath $raw.key).Path))
        }
        if ($same) { Stop-WithWords 'the root key and the deploy key in the private settings are the same key; they must be two different keys' }
    }
    $web = ''
    if ($raw.PSObject.Properties.Name -contains 'web_host' -and $raw.web_host) { $web = [string]$raw.web_host }
    $team = @()
    if ($raw.PSObject.Properties.Name -contains 'team_hosts' -and $raw.team_hosts) { $team = @($raw.team_hosts | ForEach-Object { [string]$_ }) }
    return [pscustomobject]@{ Host = [string]$raw.host; Key = [string]$raw.key; RootKey = $rootKey; OwnRoot = $ownRoot
        Known = $known; Web = $web; Team = $team }
}

# The options of every ssh and scp: only the MAATS key of that user (root's own key for root), only MAATS's
# known_hosts (the PC's global one is ignored too), no agent, no prompts, no forwarding, the PC's own SSH
# settings ignored, one connection attempt.
function Get-SshOptions($S, [string]$User) {
    $key = $S.Key
    if ($User -eq 'root') { $key = $S.RootKey }
    return @('-F', 'none', '-i', $key,
        '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-o', 'BatchMode=yes',
        '-o', "UserKnownHostsFile=$($S.Known)", '-o', "GlobalKnownHostsFile=$($S.Known)",
        '-o', 'StrictHostKeyChecking=yes',
        '-o', 'PreferredAuthentications=publickey', '-o', 'ConnectionAttempts=1',
        '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes',
        '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=4')
}

function Invoke-Remote($S, [string]$User, [string]$Command) {
    $arguments = @(Get-SshOptions $S $User) + @('-T', "$User@$($S.Host)", $Command)
    if ($DryRun) { Write-Output ('WOULD RUN: ssh ' + ($arguments -join ' ')); return }
    & ssh.exe @arguments
    $code = $LASTEXITCODE
    if ($code -eq 255) { Stop-WithWords 'SSH could not log in or lost the connection; stopping here (no second try)' }
    if ($code -ne 0) { Stop-WithWords "the server said no (exit code $code); see above" }
}

function Send-File($S, [string]$User, [string]$Local, [string]$Remote) {
    $arguments = @(Get-SshOptions $S $User) + @('-q', $Local, "$User@$($S.Host):$Remote")
    if ($DryRun) { Write-Output ('WOULD RUN: scp ' + ($arguments -join ' ')); return }
    & scp.exe @arguments
    if ($LASTEXITCODE -ne 0) { Stop-WithWords 'the file could not be sent (SSH could not log in or lost the connection); stopping here (no second try)' }
}

function Get-CommitId {
    # Windows PowerShell 5.1 turns a native program's error words into a stopping error under 'Stop': here the
    # exit code is checked instead, so a wrong name gets the plain sentence.
    $before = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $full = & git -C $Repo rev-parse --verify --quiet "$Commit^{commit}" 2>$null
        $code = $LASTEXITCODE
    } catch {
        $full = $null
        $code = 1
    } finally {
        $ErrorActionPreference = $before
    }
    if ($code -ne 0 -or -not $full) { Stop-WithWords "no commit called $Commit" }
    return ([string]$full).Trim()
}

function Write-RootKeyWarning($S) {
    if (-not $S.OwnRoot) {
        Write-Output 'WARNING: no "root_key" in the private settings, so the deploy key logs in as root too. A separate root key is safer; until then remove root''s MAATS line between installs.'
    }
}

function New-WorkFolder([string]$Id) {
    $work = Join-Path ([System.IO.Path]::GetTempPath()) "maats-ship-$Id"
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    New-Item -ItemType Directory -Path $work | Out-Null
    return $work
}

switch ($Action) {
    'check' {
        $S = Read-Settings
        Write-Output 'The private settings are complete: the server address, the key, the known host key.'
        if ($S.Web) { Write-Output 'The web address is set.' } else { Write-Output 'No web address yet (needed only for web-address).' }
        Write-Output 'SUCCESS'
    }
    'install' {
        $S = Read-Settings
        Write-RootKeyWarning $S
        $full = Get-CommitId
        $id = $full.Substring(0, 12)
        $public = "$($S.Key).pub"
        if (-not (Test-Path -LiteralPath $public -PathType Leaf)) { Stop-WithWords 'the public half of the MAATS key (<key>.pub) is not there' }
        $work = New-WorkFolder $id
        $kit = Join-Path $work "maats-kit-$id.tar"
        # Line ends exactly as committed (LF), whatever this PC's git does by default: bash would fail on CRLF.
        if ($DryRun) {
            Write-Output "WOULD RUN: git -c core.autocrlf=false -c core.eol=lf archive --format=tar -o $kit $full -- server/deploy"
        } else {
            & git -c core.autocrlf=false -c core.eol=lf -C $Repo archive --format=tar -o $kit $full -- server/deploy
            if ($LASTEXITCODE -ne 0) { Stop-WithWords 'git could not make the kit' }
        }
        $remote = "/root/maats-kit-$id"
        Send-File $S 'root' $kit "$remote.tar"
        Send-File $S 'root' $public "$remote.pub"
        $command = 'd=REMOTE; rm -rf $d && mkdir -m 700 $d && tar -xf $d.tar -C $d && bash $d/server/deploy/install.sh --deploy-key-file $d.pub; rc=$?; rm -rf $d $d.tar $d.pub; exit $rc'
        Invoke-Remote $S 'root' $command.Replace('REMOTE', $remote)
        Remove-Item -LiteralPath $work -Recurse -Force
        Write-Output 'SUCCESS'
    }
    'ship' {
        $S = Read-Settings
        $full = Get-CommitId
        $id = $full.Substring(0, 12)
        $work = New-WorkFolder $id
        $bundle = Join-Path $work "maats-$id.tar"
        if ($DryRun) {
            Write-Output "WOULD RUN: $Python server/deploy/bundle.py build --commit $full --out $bundle"
            $sha = '<the-bundle-SHA-256>'
        } else {
            & $Python (Join-Path $Repo 'server\deploy\bundle.py') build --commit $full --out $bundle
            if ($LASTEXITCODE -ne 0) { Stop-WithWords 'the bundle could not be made; see above' }
            $sha = ''
            if (Test-Path -LiteralPath "$bundle.sha256" -PathType Leaf) {
                $sha = ((Get-Content -LiteralPath "$bundle.sha256" -Raw -Encoding ASCII) -split '\s+')[0]
            }
            if ($sha -notmatch '^[0-9a-f]{64}$') { Stop-WithWords 'the bundle''s SHA-256 file is missing or not valid' }
        }
        $remote = "/opt/maats/incoming/maats-$id.tar"
        Send-File $S 'maats-deploy' $bundle "$remote.part"
        # The server checks that it holds exactly the bundle made here before anything is released.
        $command = 'echo ''SHA  REMOTE.part'' | sha256sum -c --quiet --strict || { rm -f REMOTE.part; echo ''FAILED: the bundle on the server is not the one sent''; exit 1; }; mv -f REMOTE.part REMOTE && chmod 0640 REMOTE && sudo -n /usr/local/sbin/maats-release ID'
        Invoke-Remote $S 'maats-deploy' $command.Replace('SHA', $sha).Replace('REMOTE', $remote).Replace('ID', $id)
        Remove-Item -LiteralPath $work -Recurse -Force
        Write-Output 'SUCCESS'
    }
    'fetch-maps' {
        $S = Read-Settings
        Invoke-Remote $S 'maats-deploy' "sudo -n /usr/bin/systemctl --no-block start maats-packs@$Maps.service"
        Write-Output "The map job ($Maps) was started on the server; 'deploy.ps1 status' shows how it goes."
    }
    'stop-maps' {
        $S = Read-Settings
        # Without -Maps, whichever map job runs is stopped (stopping one that does not run is harmless).
        $which = @($Maps)
        if (-not $PSBoundParameters.ContainsKey('Maps')) { $which = @('satellite', 'street', 'all') }
        $command = (@($which | ForEach-Object { "sudo -n /usr/bin/systemctl stop maats-packs@$_.service" }) -join ' && ')
        Invoke-Remote $S 'maats-deploy' $command
        Write-Output 'SUCCESS'
    }
    'status' {
        $S = Read-Settings
        $which = @('satellite', 'street', 'all')
        if ($PSBoundParameters.ContainsKey('Maps')) { $which = @($Maps) }
        $command = 'systemctl status --no-pager --lines=0 maats-server.service; systemctl list-units --all --no-pager --plain ''maats-packs@*'''
        foreach ($one in $which) {
            $command += "; echo '--- the map job ($one), its last lines:'; sudo -n /usr/bin/journalctl --no-pager -n 40 -o short-iso -u maats-packs@$one.service"
        }
        $command += '; curl -s --max-time 5 http://127.0.0.1:4300/health; echo'
        Invoke-Remote $S 'maats-deploy' $command
    }
    'web-address' {
        $S = Read-Settings
        Write-RootKeyWarning $S
        if ($Remove) {
            Invoke-Remote $S 'root' '/usr/local/sbin/maats-caddy-change --remove'
        } else {
            if ($S.Web -notmatch '^maats(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$') {
                Stop-WithWords 'the web address in the private settings must be a host name starting with "maats."'
            }
            $command = "/usr/local/sbin/maats-caddy-change --host $($S.Web)"
            foreach ($team in $S.Team) {
                if ($team -notmatch '^[A-Za-z0-9.-]{1,253}$') { Stop-WithWords 'a team name in the private settings is not a plain host name' }
                $command += " --team-host $team"
            }
            Invoke-Remote $S 'root' $command
        }
        Write-Output 'SUCCESS'
    }
}
