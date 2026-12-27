[CmdletBinding(SupportsShouldProcess,ConfirmImpact='High')]
param([Parameter(Mandatory)][string]$BridgeDirectory)
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
if (-not [OperatingSystem]::IsWindows()) { throw 'Unregistration is Windows-only.' }
$directory=(Resolve-Path -LiteralPath $BridgeDirectory).Path
$manifest=Join-Path $directory 'com.nobodyworld.typing_assistant.json'
$keyName='Software\Microsoft\Edge\NativeMessagingHosts\com.nobodyworld.typing_assistant'
$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($keyName)
$registered=if($key){try{$key.GetValue('')}finally{$key.Dispose()}}else{$null}
if ($registered -and $registered -ne $manifest) { throw 'A different bridge owns this registration. Nothing was removed.' }
if ($registered -and $PSCmdlet.ShouldProcess($manifest,'Remove only this exact current-user Edge registration')) {
    [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($keyName,$false)
}
Write-Host 'User data and program files were preserved. Disable startup separately using the exact executable/profile. Remove the extension explicitly in Edge.'
