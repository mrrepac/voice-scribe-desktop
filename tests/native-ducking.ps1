# Optional Windows integration test. Other playing apps are briefly attenuated.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$helper = Join-Path $root 'native\bin\VoiceScribe.Native.exe'
if (-not (Test-Path -LiteralPath $helper)) { throw 'Build native/build.ps1 first.' }
$probe = Join-Path ([IO.Path]::GetTempPath()) ("VoiceScribe-AudioProbe-" + [guid]::NewGuid() + ".exe")
$compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" }
$children = [Collections.Generic.List[Diagnostics.Process]]::new()

function Start-Child([string]$file) {
    $info = [Diagnostics.ProcessStartInfo]::new($file)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $child = [Diagnostics.Process]::Start($info)
    $children.Add($child)
    return $child
}
function Read-Line($child) {
    $read = $child.StandardOutput.ReadLineAsync()
    if (-not $read.Wait(6000) -or $null -eq $read.Result) { throw "No response from $($child.Id)" }
    return $read.Result
}
function Start-Helper {
    $child = Start-Child $helper
    if ((Read-Line $child | ConvertFrom-Json).event -ne 'ready') { throw 'Helper startup failed.' }
    return $child
}
function Send-Command($child, [string]$name) {
    $child.StandardInput.WriteLine((@{ id = 1; command = $name } | ConvertTo-Json -Compress))
    do { $reply = Read-Line $child | ConvertFrom-Json } until ($reply.id -eq 1)
    if (-not $reply.ok) { throw "$name failed: $($reply.error)" }
}
function Volume($player, [string]$value = 'read') {
    $player.StandardInput.WriteLine($value)
    return [double]::Parse((Read-Line $player), [Globalization.CultureInfo]::InvariantCulture)
}
function Expect-Volume($player, [double]$expected, [string]$label) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $actual = Volume $player
        if ([Math]::Abs($actual - $expected) -lt 0.001) {
            Write-Output ("{0}: {1:0.000} ({2} ms)" -f $label, $actual, $timer.ElapsedMilliseconds)
            return
        }
        Start-Sleep -Milliseconds 40
    } while ($timer.ElapsedMilliseconds -lt 4000)
    throw "$label expected $expected but saw $actual."
}

try {
    $sources = (Get-ChildItem (Join-Path $root 'native') -Filter '*.cs').FullName
    & $compiler /nologo /target:exe /main:VoiceScribe.Native.AudioDuckingProbe "/out:$probe" /reference:System.Web.Extensions.dll $sources (Join-Path $PSScriptRoot 'AudioDuckingProbe.cs')
    if ($LASTEXITCODE) { throw 'Could not compile the silent playback fixture.' }
    $player = Start-Child $probe
    $initial = Volume $player
    if ($initial -lt 0.01) { throw 'Silent fixture started at zero volume.' }
    $native = Start-Helper
    Send-Command $native 'duckAudio'
    Expect-Volume $player ($initial * 0.1) 'Recording'
    Send-Command $native 'duckAudio'
    Expect-Volume $player ($initial * 0.1) 'Repeated start'
    $late = Start-Child $probe
    Expect-Volume $late ($initial * 0.1) 'Playback started during recording'
    Send-Command $native 'restoreAudio'
    Expect-Volume $player $initial 'Normal stop'
    Expect-Volume $late $initial 'Late playback restored'

    $null = Volume $player '0.63'
    Send-Command $native 'duckAudio'
    Expect-Volume $player 0.063 'Custom initial volume'
    $null = Volume $player '0.41'
    Send-Command $native 'restoreAudio'
    Expect-Volume $player 0.41 'Manual mixer change preserved'

    foreach ($exitMode in @('EOF', 'Kill')) {
        Send-Command $native 'duckAudio'
        Expect-Volume $player 0.041 "Before $exitMode"
        if ($exitMode -eq 'EOF') { $native.StandardInput.Close() } else { $native.Kill() }
        if (-not $native.WaitForExit(6000)) { throw "Helper did not exit after $exitMode." }
        Expect-Volume $player 0.41 "Restored after $exitMode"
        if ($exitMode -eq 'EOF') { $native = Start-Helper }
    }
}
finally {
    # EOF lets every surviving helper restore volumes before its process exits.
    foreach ($child in $children) {
        if (-not $child.HasExited) { $child.StandardInput.Close() }
    }
    foreach ($child in $children) {
        if (-not $child.WaitForExit(6000)) { $child.Kill(); $child.WaitForExit() }
        $child.Dispose()
    }
    if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe }
}
