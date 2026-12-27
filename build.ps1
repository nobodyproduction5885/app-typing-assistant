# NW-ScriptId: ps-8a5f2d1e-7c9b-4af2-a351-f2b4b2f7c629
# NW-Revision: 0
[CmdletBinding()]
param(
    [ValidateSet('Verify','Restore','Build','TestCore','TestProviderClient','TestProvider','TestWorker','TestBrowser','Test','Run','Publish')]
    [string]$Task = 'Verify',
    [ValidatePattern('^[A-Za-z0-9-]{1,32}$')][string]$Profile = 'default'
)
Set-StrictMode -Version Latest
$ScriptId = 'ps-8a5f2d1e-7c9b-4af2-a351-f2b4b2f7c629'
$ScriptRevision = 0
$ScriptRef = "$ScriptId-r$ScriptRevision"
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'Use PowerShell 7 (pwsh). This script never installs prerequisites automatically.' }
$Root = $PSScriptRoot
$Evidence = Join-Path $Root ('artifacts/evidence/' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE. No acceptance is claimed." }
}
function Require-Tool([string]$Name) {
    $tool = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $tool) { throw "Missing $Name. Install the documented prerequisite explicitly, then rerun." }
    return $tool.Source
}
function Test-IsWindows { return [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::Windows) }
function Restore-Source {
    $dotnet = Require-Tool 'dotnet'
    $sdk = (& $dotnet --version).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'The SDK pinned by global.json is not installed.' }
    Write-Host "Using SDK $sdk. Exact project/package identities are in source."
    $projects = @(Get-ChildItem (Join-Path $Root 'src'), (Join-Path $Root 'tests') -Filter *.csproj -Recurse)
    $locked = @($projects | Where-Object { -not (Test-Path (Join-Path $_.Directory.FullName 'packages.lock.json')) }).Count -eq 0
    $arguments = @('restore', 'TypingAssistant.slnx')
    if ($locked) { $arguments += '--locked-mode' } else { Write-Host 'First restore: generating NuGet lockfiles. Review and retain these before accepting a distributable build.' }
    Invoke-Checked $dotnet $arguments
}
function Build-Source {
    if (-not (Test-IsWindows)) { throw 'The complete desktop solution must be built and validated on Windows.' }
    Restore-Source
    Invoke-Checked (Require-Tool 'dotnet') @('build','TypingAssistant.slnx','-c','Release','--no-restore')
}
function Test-Core {
    New-Item -ItemType Directory -Path $Evidence -Force | Out-Null
    Invoke-Checked (Require-Tool 'dotnet') @('run','--project','tests/Typing.Core.Tests','-c','Release','--','--output',(Join-Path $Evidence 'core-tests.json'))
}
function Test-ProviderClient {
    New-Item -ItemType Directory -Path $Evidence -Force | Out-Null
    Invoke-Checked (Require-Tool 'dotnet') @('run','--project','tests/Typing.Providers.Tests','-c','Release','--','--node',(Require-Tool 'node'),'--root',$Root,'--output',(Join-Path $Evidence 'provider-client-tests.json'))
}
function Test-Provider { Invoke-Checked (Require-Tool 'node') @('--test','tests/provider/provider.test.mjs') }
function Test-Worker { Invoke-Checked (Require-Tool 'node') @('--test','tests/extension/worker.test.mjs') }
function Test-Browser {
    $python = Require-Tool 'python'
    Invoke-Checked $python @('tests/browser/run.py')
}
Push-Location $Root
try {
    switch ($Task) {
        'Verify' {
            foreach ($name in @('TypingAssistant.slnx','global.json','extension/edge/dist/manifest.json','providers/prompt-vault-readonly/server.mjs','README.md')) {
                if (-not (Test-Path (Join-Path $Root $name))) { throw "Package is missing $name" }
            }
            Write-Host 'Required source entry points exist. This is not compilation or runtime acceptance.'
        }
        'Restore' { Restore-Source }
        'Build' { Build-Source }
        'TestCore' { Test-Core }
        'TestProviderClient' { Test-ProviderClient }
        'TestProvider' { Test-Provider }
        'TestWorker' { Test-Worker }
        'TestBrowser' { Test-Browser }
        'Test' { Build-Source; Test-Core; Test-ProviderClient; Test-Provider; Test-Worker }
        'Run' { Build-Source; Invoke-Checked (Require-Tool 'dotnet') @('run','--project','src/Typing.Windows','-c','Release','--no-build','--','--profile',$Profile) }
        'Publish' {
            Build-Source; Test-Core; Test-ProviderClient; Test-Provider; Test-Worker
            $destination = Join-Path $Root 'artifacts/windows'
            if (Test-Path $destination) { throw 'artifacts/windows already exists. Preserve/rename that candidate explicitly before producing another; no automatic cleanup is performed.' }
            New-Item -ItemType Directory $destination | Out-Null
            foreach ($item in @(@('Typing.Windows','app'),@('Typing.NativeBridge','bridge'),@('Typing.Cli','cli'),@('Typing.Fixture','fixture'))) {
                Invoke-Checked (Require-Tool 'dotnet') @('publish',("src/"+$item[0]),'-c','Release','-r','win-x64','--self-contained','true','-p:RestoreLockedMode=true','-o',(Join-Path $destination $item[1]))
            }
            Copy-Item 'extension/edge/dist' (Join-Path $destination 'edge-extension') -Recurse
            $files = @(Get-ChildItem $destination -Recurse -File | ForEach-Object { @{ path = [IO.Path]::GetRelativePath($destination,$_.FullName).Replace('\','/'); sha256=(Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() } })
            @{ schemaVersion=1; product='app-typing-assistant'; version='0.1.0'; sdk=(& dotnet --version).Trim(); files=$files; nativeAcceptance='NOT_RUN_BY_PUBLISH' } | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $destination 'build-manifest.json') -Encoding utf8NoBOM
            Write-Host "Candidate published to $destination. Installed Windows/Edge acceptance is still required."
        }
    }
}
finally { Pop-Location }
