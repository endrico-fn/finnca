param(
  [string]$Version = "",
  [switch]$Silent
)

$ErrorActionPreference = "Stop"
$Repo = "endrico-fn/finnca"

if ([string]::IsNullOrWhiteSpace($Version)) {
  $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -UseBasicParsing
  $Version = $Release.tag_name
  if ([string]::IsNullOrWhiteSpace($Version)) {
    throw "Failed to resolve latest Finnca release tag from GitHub."
  }
}

$RawVer = $Version.TrimStart("v")
$Asset = "Finnca_${RawVer}_x64-setup.exe"
$BaseUrl = "https://github.com/$Repo/releases/download/$Version"
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("finnca-install-" + [System.Guid]::NewGuid().ToString("N"))

New-Item -ItemType Directory -Path $TempDir | Out-Null

try {
  $InstallerPath = Join-Path $TempDir $Asset
  $SumsPath = Join-Path $TempDir "SHA256SUMS.txt"

  Write-Host "Downloading Finnca $Version ($Asset)..."
  Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $InstallerPath -UseBasicParsing
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing

  $ExpectedLine = Get-Content $SumsPath | Where-Object { $_ -match "\s+\*?$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $ExpectedLine) {
    throw "Checksum entry for $Asset not found in SHA256SUMS.txt."
  }

  $ExpectedHash = ($ExpectedLine -split "\s+")[0].ToUpperInvariant()
  $ActualHash = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToUpperInvariant()

  if ($ExpectedHash -ne $ActualHash) {
    throw "SHA-256 verification failed for $Asset.`nExpected: $ExpectedHash`nActual:   $ActualHash"
  }

  Write-Host "SHA-256 verified. Launching installer..."
  $InstallArgs = @()
  if ($Silent) {
    $InstallArgs += "/S"
  }
  $Process = Start-Process -FilePath $InstallerPath -ArgumentList $InstallArgs -Wait -PassThru
  if ($Process.ExitCode -ne 0) {
    throw "Installer exited with code $($Process.ExitCode)."
  }

  Write-Host "Finnca $Version installed successfully."
} finally {
  if (Test-Path $TempDir) {
    Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
