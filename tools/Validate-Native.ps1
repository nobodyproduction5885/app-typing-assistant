[CmdletBinding()]
param([string]$Profile='acceptance')
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
& (Join-Path $root 'build.ps1') -Task Build -Profile $Profile
if (-not $?) { throw 'Build did not pass.' }
$fixture=Join-Path $root 'src/Typing.Fixture/bin/Release/net10.0-windows/Typing.Fixture.exe'
$companion=Join-Path $root 'src/Typing.Windows/bin/Release/net10.0-windows/Typing.Windows.exe'
Start-Process $fixture
Start-Process $companion -ArgumentList @('--profile',$Profile)
Write-Host 'Two synthetic acceptance applications were launched. This launch is NOT a passing test. Follow docs/WINDOWS-ACCEPTANCE.md and record observed outcomes.'
