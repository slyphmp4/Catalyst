# Runs only on a disposable GitHub-hosted Windows runner after normal CI.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This release smoke test is intended for a GitHub-hosted Windows runner.'
}
$version = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
if ($version -ne '1.2.3') { throw 'Unexpected release version' }
git merge-base --is-ancestor 5290f6f0b89726e662b3f3988f61572497c6190f HEAD
if ($LASTEXITCODE -ne 0) { throw 'Release source does not include tested PR #15' }
$archive = Join-Path $env:RUNNER_TEMP 'bach-0.11.5-windows-x64.zip'
$dir = Join-Path $env:RUNNER_TEMP 'bach-cli'
Invoke-WebRequest -Uri 'https://github.com/usebach/bach-installer/releases/download/v0.11.5/bach-0.11.5-windows-x64.zip' -OutFile $archive
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne 'c8caa233395310f551f42c57d130bce374a8fe5309256b0595942825abf07cd5') { throw 'Bach archive checksum mismatch' }
Expand-Archive -LiteralPath $archive -DestinationPath $dir
$bach = @(Get-ChildItem -LiteralPath $dir -Recurse -File -Filter 'bach.exe')
if ($bach.Count -ne 1 -or !(Test-Path -LiteralPath (Join-Path $bach[0].DirectoryName 'bach-setup.exe'))) { throw 'Invalid Bach distribution' }
$cli = $bach[0].FullName
& $cli doctor bach.toml
if ($LASTEXITCODE -ne 0) { throw 'Bach doctor failed' }
$result = & $cli build bach.toml --json
if ($LASTEXITCODE -ne 0) { throw 'Bach build failed' }
$build = ($result -join "`n") | ConvertFrom-Json
if (!$build.setup) { throw 'Bach did not report an installer path' }
$setup = (Resolve-Path -LiteralPath $build.setup).Path
$feedPath = Join-Path (Split-Path $setup) 'latest.json'
$feed = Get-Content -LiteralPath $feedPath -Raw | ConvertFrom-Json
$name = [IO.Path]::GetFileName($setup) -replace '[^a-zA-Z0-9._-]', '-'
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
if ($feed.version -ne $version -or $feed.sha256 -ne $hash -or $feed.url -ne "https://github.com/slyphmp4/catalyst/releases/download/v$version/$name") {
  throw 'Installer or update feed does not match the checked-in release'
}
$install = Join-Path $env:RUNNER_TEMP 'CatalystInstallSmoke'
$proc = Start-Process -FilePath $setup -ArgumentList @('--silent', '--dir', ('"{0}"' -f $install)) -Wait -PassThru
if ($proc.ExitCode -ne 0) { throw "Installer exit code $($proc.ExitCode)" }
foreach ($relative in @('catalyst.exe','resources/app.asar')) {
  $installed = Join-Path $install $relative
  $original = Join-Path 'dist/win-unpacked' $relative
  if (!(Test-Path -LiteralPath $installed -PathType Leaf)) { throw "Installed file missing: $relative" }
  if ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $original).Hash) {
    throw "Installed file differs from packaged file: $relative"
  }
}
$stage = Join-Path $env:RUNNER_TEMP 'catalyst-release'
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item -LiteralPath $setup -Destination (Join-Path $stage $name)
Copy-Item -LiteralPath $feedPath -Destination (Join-Path $stage 'latest.json')
[IO.File]::WriteAllText((Join-Path $stage 'SHA256SUMS.txt'), "$hash  $name`n", [Text.Encoding]::ASCII)
Write-Host "Verified $name ($hash)"
