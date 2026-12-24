# Builds the Windows installer: release\zeithub.nota-setup-<version>.exe
# Needs .NET SDK 8 and NSIS 3 (makensis in PATH, or pass -Makensis).
param([string]$Makensis = 'makensis')
$ErrorActionPreference = 'Stop'
$version = ([xml](Get-Content "$PSScriptRoot\zeithub.nota.csproj")).Project.PropertyGroup.Version
$app = "$PSScriptRoot\bin\app"
if (Test-Path $app) { Remove-Item $app -Recurse -Force }
dotnet publish "$PSScriptRoot\zeithub.nota.csproj" -c Release -o $app
if ($LASTEXITCODE) { throw 'dotnet publish failed' }
New-Item -ItemType Directory -Force "$PSScriptRoot\release" | Out-Null
$out = "$PSScriptRoot\release\zeithub.nota-setup-$version.exe"
& $Makensis /V2 "/DVERSION=$version" "/DSRC=$app" "/DOUTFILE=$out" "$PSScriptRoot\installer\nota.nsi"
if ($LASTEXITCODE) { throw 'makensis failed' }
Get-Item $out | Select-Object FullName, Length
