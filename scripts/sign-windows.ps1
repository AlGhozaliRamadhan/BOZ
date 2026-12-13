# Authenticode-sign one Windows binary.
#
# Tauri invokes this through `bundle.windows.signCommand` when the signing
# config overlay is used:
#
#   tauri build --bundles nsis --config src-tauri/tauri.signing.conf.json
#
# The same command is used for the application exe, the NSIS installer, the
# generated uninstaller, and the NSIS plugin DLLs. Signing is opt-in: with no
# certificate configured the script reports that and exits 0, so unsigned
# local builds keep working. Set REQUIRE_AUTHENTICODE_SIGNING=true (or pass
# -RequireSignature) to turn a missing certificate into a hard failure.
#
# Supported certificate sources
# -----------------------------
# 1. PFX file or base64-encoded PFX (the Tauri/GitHub Actions convention):
#      WINDOWS_CERTIFICATE_PATH      path to a .pfx
#      WINDOWS_CERTIFICATE           base64 of a .pfx (used when the path is not set)
#      WINDOWS_CERTIFICATE_PASSWORD  PFX password (optional)
#      WINDOWS_TIMESTAMP_URL         RFC 3161 timestamp server
#                                    (default http://timestamp.digicert.com)
#
# 2. Azure Artifact Signing (formerly Trusted Signing) through
#    `artifact-signing-cli`:
#      AZURE_ARTIFACT_SIGNING_ENDPOINT  e.g. https://wus2.codesigning.azure.net
#      AZURE_ARTIFACT_SIGNING_ACCOUNT
#      AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE
#      ARTIFACT_SIGNING_CLI             optional path to the CLI
#      AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET are read by the CLI.
#    The script points the CLI at the signtool it found, because the CLI's
#    built-in default is a specific SDK version that may not be installed.
#
# Files under `resources/` (the bundled Node.js runtime, the Next.js server,
# and the sharp/libvips native libraries) are third-party code and are
# deliberately left untouched; signing them with the BOZ publisher identity
# would misrepresent them.
#
# Exit codes: 0 signed or intentionally skipped, 1 signing/verification failed.

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Path,
  [switch]$RequireSignature,
  [switch]$SkipTimestamp
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$defaultTimestampUrl = 'http://timestamp.digicert.com'

function Write-Step([string]$Message) {
  Write-Host "[sign] $Message"
}

function Get-SignTool {
  if (-not [string]::IsNullOrWhiteSpace($env:TAURI_WINDOWS_SIGNTOOL_PATH)) {
    if (Test-Path -LiteralPath $env:TAURI_WINDOWS_SIGNTOOL_PATH -PathType Leaf) {
      return (Resolve-Path -LiteralPath $env:TAURI_WINDOWS_SIGNTOOL_PATH).Path
    }
    throw "TAURI_WINDOWS_SIGNTOOL_PATH points at a missing file: $env:TAURI_WINDOWS_SIGNTOOL_PATH"
  }

  $command = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }

  $roots = @()
  foreach ($key in @(
      'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots',
      'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots'
    )) {
    try {
      $root = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).KitsRoot10
      if (-not [string]::IsNullOrWhiteSpace($root)) { $roots += $root }
    } catch {
      # Key absent on machines without the Windows SDK.
    }
  }
  $roots += @(
    'C:\Program Files (x86)\Windows Kits\10',
    'C:\Program Files\Windows Kits\10'
  )

  foreach ($root in ($roots | Select-Object -Unique)) {
    $bin = Join-Path $root 'bin'
    if (-not (Test-Path -LiteralPath $bin -PathType Container)) { continue }
    $kits = Get-ChildItem -LiteralPath $bin -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending
    foreach ($kit in $kits) {
      foreach ($arch in @('x64', 'arm64', 'x86')) {
        $candidate = Join-Path (Join-Path $kit.FullName $arch) 'signtool.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
      }
    }
  }

  throw 'signtool.exe was not found. Install the Windows 10/11 SDK or set TAURI_WINDOWS_SIGNTOOL_PATH.'
}

function Get-ArtifactSigningCli {
  if (-not [string]::IsNullOrWhiteSpace($env:ARTIFACT_SIGNING_CLI)) {
    if (Test-Path -LiteralPath $env:ARTIFACT_SIGNING_CLI -PathType Leaf) {
      return (Resolve-Path -LiteralPath $env:ARTIFACT_SIGNING_CLI).Path
    }
    throw "ARTIFACT_SIGNING_CLI points at a missing file: $env:ARTIFACT_SIGNING_CLI"
  }
  $command = Get-Command artifact-signing-cli -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  $command = Get-Command artifact-signing-cli.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  throw 'artifact-signing-cli was not found. Install it with "cargo install artifact-signing-cli" or set ARTIFACT_SIGNING_CLI.'
}

function Test-FileSignature([string]$File, [bool]$RequireTimestamp) {
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ($signature.Status -ne 'Valid') {
    throw "Authenticode verification failed for $File ($($signature.Status)): $($signature.StatusMessage)"
  }
  if ($RequireTimestamp -and $null -eq $signature.TimeStamperCertificate) {
    throw "The signature on $File has no timestamp. Without one it expires with the certificate."
  }
  $subject = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '<unknown>' }
  Write-Step "Verified signature: $subject"
}

$resolved = (Resolve-Path -LiteralPath $Path -ErrorAction Stop).Path
if (-not (Test-Path -LiteralPath $resolved -PathType Leaf)) {
  throw "Not a file: $resolved"
}

if ($resolved -match '(?i)[\\/]resources[\\/]') {
  Write-Step "Skipping bundled third-party runtime file: $resolved"
  exit 0
}

$timestampUrl = $env:WINDOWS_TIMESTAMP_URL
if ([string]::IsNullOrWhiteSpace($timestampUrl)) { $timestampUrl = $defaultTimestampUrl }
$requireTimestamp = -not $SkipTimestamp

$azureEndpoint = $env:AZURE_ARTIFACT_SIGNING_ENDPOINT
$azureAccount = $env:AZURE_ARTIFACT_SIGNING_ACCOUNT
$azureProfile = $env:AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE
if ([string]::IsNullOrWhiteSpace($azureProfile)) {
  # Older local setups used the shorter name; keep them working.
  $azureProfile = $env:AZURE_ARTIFACT_SIGNING_PROFILE
}
$useAzure = -not [string]::IsNullOrWhiteSpace($azureEndpoint) -and
  -not [string]::IsNullOrWhiteSpace($azureAccount) -and
  -not [string]::IsNullOrWhiteSpace($azureProfile)

$pfxPath = $env:WINDOWS_CERTIFICATE_PATH
$base64Certificate = $env:WINDOWS_CERTIFICATE
$certificatePassword = $env:WINDOWS_CERTIFICATE_PASSWORD
$temporaryPfx = $null

$usePfx = -not $useAzure -and (
  -not [string]::IsNullOrWhiteSpace($pfxPath) -or
  -not [string]::IsNullOrWhiteSpace($base64Certificate)
)

if (-not $useAzure -and -not $usePfx) {
  if ($RequireSignature -or $env:REQUIRE_AUTHENTICODE_SIGNING -eq 'true') {
    throw @'
No Authenticode certificate is configured.

Set WINDOWS_CERTIFICATE_PATH (or WINDOWS_CERTIFICATE base64) plus
WINDOWS_CERTIFICATE_PASSWORD, or the AZURE_ARTIFACT_SIGNING_* variables.
See docs/windows-signing.md for how to obtain a certificate and enable it in
GitHub Actions.
'@
  }
  Write-Warning "[sign] No Authenticode certificate configured. $resolved will stay unsigned; see docs/windows-signing.md."
  exit 0
}

try {
  if ($useAzure) {
    $cli = Get-ArtifactSigningCli
    $description = $env:AZURE_ARTIFACT_SIGNING_DESCRIPTION
    if ([string]::IsNullOrWhiteSpace($description)) { $description = 'BOZ' }
    if ([string]::IsNullOrWhiteSpace($env:SIGNTOOL_PATH)) {
      $env:SIGNTOOL_PATH = Get-SignTool
    }
    Write-Step "Signing with Azure Artifact Signing: $resolved"
    & $cli -e $azureEndpoint -a $azureAccount -c $azureProfile -d $description $resolved
    if ($LASTEXITCODE -ne 0) {
      throw "artifact-signing-cli exited with code $LASTEXITCODE for $resolved"
    }
  } else {
    if (-not [string]::IsNullOrWhiteSpace($pfxPath)) {
      $resolvedPfx = (Resolve-Path -LiteralPath $pfxPath -ErrorAction Stop).Path
    } else {
      $temporaryPfx = [System.IO.Path]::Combine(
        [System.IO.Path]::GetTempPath(),
        "boz-signing-$([Guid]::NewGuid().ToString('N')).pfx"
      )
      $bytes = [Convert]::FromBase64String(($base64Certificate -replace '\s', ''))
      [System.IO.File]::WriteAllBytes($temporaryPfx, $bytes)
      $resolvedPfx = $temporaryPfx
    }

    $signTool = Get-SignTool
    $signArgs = @('sign', '/fd', 'SHA256', '/f', $resolvedPfx)
    if (-not [string]::IsNullOrEmpty($certificatePassword)) {
      $signArgs += @('/p', $certificatePassword)
    }
    $signArgs += @('/d', 'BOZ')
    if ($requireTimestamp) {
      $signArgs += @('/tr', $timestampUrl, '/td', 'SHA256')
    }
    $signArgs += $resolved

    Write-Step "Signing with signtool: $resolved"
    & $signTool @signArgs
    if ($LASTEXITCODE -ne 0) {
      throw "signtool exited with code $LASTEXITCODE for $resolved"
    }
  }

  Test-FileSignature -File $resolved -RequireTimestamp $requireTimestamp
  exit 0
} finally {
  if ($temporaryPfx -and (Test-Path -LiteralPath $temporaryPfx)) {
    Remove-Item -LiteralPath $temporaryPfx -Force -ErrorAction SilentlyContinue
  }
}
