# Verify the Windows-facing identity of the built artifacts.
#
# A release should never ship a setup whose icon or version resource fell back
# to a generic/default one. This gate checks the icon actually embedded in the
# installer and the application exe against src-tauri/icons/icon.ico, and checks
# the Properties metadata users see before they run anything.
#
#   ./scripts/verify-windows-artifacts.ps1 `
#     -InstallerPath path/to/setup.exe `
#     -ApplicationPath path/to/boz-desktop.exe `
#     -ExpectedVersion 2.9.2-1

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InstallerPath,
  [Parameter(Mandatory = $true)][string]$ApplicationPath,
  [Parameter(Mandatory = $true)][string]$ExpectedVersion,
  [string]$ExpectedProductName = 'BOZ',
  [string]$ExpectedCompany = 'AlGhozali Ramadhan',
  [string]$SourceIcon = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

if ([string]::IsNullOrWhiteSpace($SourceIcon)) {
  # A plain 32x32 PNG, not the .ico: System.Drawing's Icon(path, 32, 32)
  # mis-decodes this ICO's 256px frame, while the PNG is byte-for-byte the
  # same image as the ICO's 32px frame.
  $SourceIcon = Join-Path $PSScriptRoot '..\src-tauri\icons\32x32.png'
}

function Get-IconBitmap([string]$File) {
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($File)
  if ($null -eq $icon) { throw "No icon resource in $File" }
  try {
    return $icon.ToBitmap()
  } finally {
    $icon.Dispose()
  }
}

function Get-SourceBitmap([string]$File) {
  return [System.Drawing.Bitmap]::new($File)
}

function Get-OpaqueFraction([System.Drawing.Bitmap]$Bitmap) {
  $opaque = 0
  $total = 0
  for ($x = 0; $x -lt $Bitmap.Width; $x++) {
    for ($y = 0; $y -lt $Bitmap.Height; $y++) {
      $total++
      if ($Bitmap.GetPixel($x, $y).A -gt 32) { $opaque++ }
    }
  }
  if ($total -eq 0) { return 0 }
  return $opaque / $total
}

function Assert-MatchesSourceIcon([string]$File, [System.Drawing.Bitmap]$Source) {
  $actual = Get-IconBitmap $File
  try {
    if ($actual.Width -ne $Source.Width -or $actual.Height -ne $Source.Height) {
      throw "Icon size mismatch for $File ($($actual.Width)x$($actual.Height) vs $($Source.Width)x$($Source.Height))"
    }
    $different = 0
    $total = $actual.Width * $actual.Height
    for ($x = 0; $x -lt $actual.Width; $x++) {
      for ($y = 0; $y -lt $actual.Height; $y++) {
        $a = $actual.GetPixel($x, $y)
        $s = $Source.GetPixel($x, $y)
        $delta = [Math]::Max(
          [Math]::Abs([int]$a.R - [int]$s.R),
          [Math]::Max(
            [Math]::Abs([int]$a.G - [int]$s.G),
            [Math]::Abs([int]$a.B - [int]$s.B)
          )
        )
        $alphaDelta = [Math]::Abs([int]$a.A - [int]$s.A)
        if ($delta -gt 48 -or $alphaDelta -gt 96) { $different++ }
      }
    }
    $fraction = $different / $total
    if ($fraction -gt 0.12) {
      throw "The icon embedded in $File does not match the BOZ mark ($([Math]::Round($fraction * 100, 1))% of pixels differ)."
    }
    Write-Host "Icon OK: $([System.IO.Path]::GetFileName($File)) carries the BOZ mark ($([Math]::Round($fraction * 100, 1))% pixel variance)."
  } finally {
    $actual.Dispose()
  }
}

function Assert-Metadata([string]$File, [bool]$IsInstaller) {
  $info = (Get-Item -LiteralPath $File).VersionInfo
  $problems = @()
  if ($info.ProductName -ne $ExpectedProductName) {
    $problems += "ProductName='$($info.ProductName)' (expected '$ExpectedProductName')"
  }
  if ([string]::IsNullOrWhiteSpace($info.FileDescription)) {
    $problems += 'FileDescription is empty'
  }
  if ([string]::IsNullOrWhiteSpace($info.CompanyName)) {
    $problems += 'CompanyName is empty'
  } elseif (-not [string]::IsNullOrWhiteSpace($ExpectedCompany) -and $info.CompanyName -ne $ExpectedCompany) {
    $problems += "CompanyName='$($info.CompanyName)' (expected '$ExpectedCompany')"
  }
  if ([string]::IsNullOrWhiteSpace($info.LegalCopyright)) {
    $problems += 'LegalCopyright is empty'
  }
  if (-not $info.FileVersion.StartsWith($ExpectedVersion, [System.StringComparison]::Ordinal)) {
    $problems += "FileVersion='$($info.FileVersion)' (expected to start with '$ExpectedVersion')"
  }
  if ($problems.Count -gt 0) {
    throw "Version metadata problems in ${File}:`n  - $($problems -join "`n  - ")"
  }
  $label = if ($IsInstaller) { 'installer' } else { 'application' }
  Write-Host "Metadata OK: $label ProductName=$($info.ProductName) CompanyName=$($info.CompanyName) FileVersion=$($info.FileVersion)"
}

$installer = (Resolve-Path -LiteralPath $InstallerPath -ErrorAction Stop).Path
$application = (Resolve-Path -LiteralPath $ApplicationPath -ErrorAction Stop).Path
$sourcePath = (Resolve-Path -LiteralPath $SourceIcon -ErrorAction Stop).Path

$source = Get-SourceBitmap $sourcePath
try {
  $sourceOpacity = Get-OpaqueFraction $source
  if ($sourceOpacity -lt 0.25) {
    throw "Source icon $sourcePath is effectively blank ($([Math]::Round($sourceOpacity * 100, 1))% opaque pixels)."
  }
  Assert-MatchesSourceIcon -File $installer -Source $source
  Assert-MatchesSourceIcon -File $application -Source $source
} finally {
  $source.Dispose()
}

Assert-Metadata -File $installer -IsInstaller $true
Assert-Metadata -File $application -IsInstaller $false

Write-Host 'Windows installer icon and metadata verification passed.'
