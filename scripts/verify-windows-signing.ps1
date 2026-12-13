# Verify Authenticode signatures on the Windows artifacts that will ship.
#
# Used by the publish workflow after `tauri build`. A release can be built
# without a certificate (the installers are then unsigned), but when signing is
# configured this script is the gate that stops an unsigned or untimestamped
# installer from being uploaded.
#
#   ./scripts/verify-windows-signing.ps1 -Path a.exe, b.exe -RequireSigned

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string[]]$Path,
  [switch]$RequireSigned,
  [string]$ExpectedPublisher = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$failed = $false
$rows = @()

foreach ($item in $Path) {
  $file = (Resolve-Path -LiteralPath $item -ErrorAction Stop).Path
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '' }
  $timestamped = $null -ne $signature.TimeStamperCertificate

  $problem = ''
  if ($signature.Status -ne 'Valid') {
    $problem = "status is $($signature.Status): $($signature.StatusMessage)"
  } elseif (-not $timestamped) {
    $problem = 'signature is not timestamped'
  } elseif (-not [string]::IsNullOrWhiteSpace($ExpectedPublisher) -and $signer -notlike "*$ExpectedPublisher*") {
    $problem = "publisher does not contain '$ExpectedPublisher'"
  }

  $rows += [pscustomobject]@{
    File        = [System.IO.Path]::GetFileName($file)
    Status      = $signature.Status
    Timestamped = $timestamped
    Publisher   = $signer
    Problem     = $problem
  }

  if ($problem) {
    if ($RequireSigned) { $failed = $true }
  }
}

$rows | Format-Table -AutoSize | Out-String -Width 220 | Write-Host

$unsigned = @($rows | Where-Object { $_.Status -ne 'Valid' })
if ($RequireSigned -and $failed) {
  throw 'Authenticode verification failed. The release must not be published with an invalid or incomplete signature.'
}
if (-not $RequireSigned -and $unsigned.Count -gt 0) {
  Write-Warning 'Artifacts are unsigned. Windows SmartScreen will show an unknown publisher and each release must build reputation from zero.'
} else {
  Write-Host "Verified Authenticode signatures on $($rows.Count) artifact(s)."
}
