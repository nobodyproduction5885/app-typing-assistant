[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][bool]$Enable,
    [ValidatePattern('^[A-Za-z0-9-]{1,32}$')][string]$Profile='default'
)
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
if (-not [OperatingSystem]::IsWindows()) { throw 'Startup registration is Windows-only.' }
$exe=(Resolve-Path -LiteralPath $Executable).Path
if ([IO.Path]::GetFileName($exe) -ne 'Typing.Windows.exe') { throw 'Select the compiled Typing.Windows.exe explicitly.' }
$name='NobodyworldTypingAssistant';$key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
try {
    $expected='"'+$exe+'" --background --profile '+$Profile
    $existing=$key.GetValue($name)
    if ($existing -and $existing -ne $expected) { throw 'Startup points to a different installation. Remove it using its exact executable/profile first.' }
    if ($PSCmdlet.ShouldProcess('Current-user startup entry', $(if($Enable){'Enable background startup'}else{'Disable this exact startup entry'}))) {
        if ($Enable) { $key.SetValue($name,$expected,[Microsoft.Win32.RegistryValueKind]::String) }
        elseif ($existing) { $key.DeleteValue($name) }
    }
} finally { $key.Dispose() }
