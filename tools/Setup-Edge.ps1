[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
    [string]$BridgeDirectory = (Join-Path $PSScriptRoot '../src/Typing.NativeBridge/bin/Release/net10.0-windows'),
    [ValidatePattern('^[A-Za-z0-9-]{1,32}$')][string]$Profile = 'default',
    [switch]$ReplaceRegistration
)
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
if (-not [OperatingSystem]::IsWindows()) { throw 'Edge registration is Windows-only.' }
$directory = (Resolve-Path -LiteralPath $BridgeDirectory).Path
$exe = Join-Path $directory 'Typing.NativeBridge.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Build or publish the NativeBridge first. No registry changes were made.' }
$manifest = Join-Path $directory 'com.nobodyworld.typing_assistant.json'
$keyName = 'Software\Microsoft\Edge\NativeMessagingHosts\com.nobodyworld.typing_assistant'
$oldKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($keyName)
$old = if ($oldKey) { try { $oldKey.GetValue('') } finally { $oldKey.Dispose() } } else { $null }
if ($old -and $old -ne $manifest -and -not $ReplaceRegistration) { throw 'A different native-host registration already exists. Review it before rerunning with -ReplaceRegistration.' }
$config = Join-Path $directory 'bridge.json'
if ((Test-Path $config) -and -not $ReplaceRegistration) {
    $previous = Get-Content $config -Raw | ConvertFrom-Json
    if ($previous.extensionId -ne $ExtensionId -or $previous.profile -ne $Profile) { throw 'This bridge has different pairing settings. Review them and explicitly authorize replacement.' }
}
if ($PSCmdlet.ShouldProcess('Current-user Edge native host', "Register $exe for the exact extension ID and profile $Profile")) {
    @{extensionId=$ExtensionId;profile=$Profile} | ConvertTo-Json | Set-Content $config -Encoding utf8NoBOM
    @{name='com.nobodyworld.typing_assistant';description='Local Typing Assistant bridge';path=$exe;type='stdio';allowed_origins=@("chrome-extension://$ExtensionId/")} | ConvertTo-Json | Set-Content $manifest -Encoding utf8NoBOM
    $key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($keyName)
    try { $key.SetValue('', $manifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $key.Dispose() }
    Write-Host 'Registered for this user only. Start the companion and use Reconnect in the extension popup. No website permissions were granted.'
}
