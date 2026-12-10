param(
  [ValidateSet('quick', 'deep')][string]$Mode = 'quick',
  [Parameter(Mandatory = $true)][string[]]$Roots,
  [string]$Ffprobe = 'ffprobe',
  [string]$Ffmpeg = 'ffmpeg',
  [string[]]$Exclude = @(),
  [int]$Workers = 4,
  [int]$DeepWorkers = 1,
  [int]$Av1HealthLimit = 1000,
  [int]$Limit = 0
)

$ErrorActionPreference = 'Stop'
$auditorRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$auditor = Join-Path $auditorRoot 'library_quality_auditor.py'
$repositoryRoot = Resolve-Path (Join-Path $auditorRoot '..\..')
$reportDir = Join-Path $repositoryRoot 'data\quality-audit'
$arguments = @(
  $auditor,
  '--output-dir', $reportDir,
  '--ffprobe', $Ffprobe,
  '--ffmpeg', $Ffmpeg,
  '--workers', $Workers,
  '--deep-workers', $DeepWorkers
)
foreach ($rootPath in $Roots) {
  $arguments += @('--root', $rootPath)
}
foreach ($excludePattern in $Exclude) {
  $arguments += @('--exclude', $excludePattern)
}
if ($Limit -gt 0) {
  $arguments += @('--limit', $Limit)
}
if ($Mode -eq 'deep') {
  $arguments += @('--deep', '--deep-min-priority', '60', '--av1-health', '--av1-health-limit', $Av1HealthLimit, '--sample-count', '3', '--sample-seconds', '2')
}

& python @arguments
if ($LASTEXITCODE -ne 0) {
  throw "Library audit failed with exit code $LASTEXITCODE"
}
