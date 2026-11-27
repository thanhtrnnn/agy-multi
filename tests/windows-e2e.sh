#!/bin/sh
# Runs tests/windows-flow.ps1 with PowerShell 7 (bundled in the .NET SDK image) in Docker (see that file for what it covers).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
plat=$(uname -m | sed "s/x86_64/amd64/;s/aarch64/arm64/")
exec docker run --rm --platform "linux/$plat" -v "$repo:/repo:ro" mcr.microsoft.com/dotnet/sdk:8.0 pwsh -NoProfile -File /repo/tests/windows-flow.ps1
