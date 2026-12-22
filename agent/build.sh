#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
version="v$(node -p "require('../package.json').version")"
mkdir -p "dist/$version"
for arch in amd64 arm64; do
  CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -ldflags "-X main.panelRelease=$version" -trimpath -buildvcs=false -o "dist/$version/linux-$arch" .
  CGO_ENABLED=0 GOOS=windows GOARCH="$arch" go build -ldflags "-X main.panelRelease=$version" -trimpath -buildvcs=false -o "dist/$version/windows-$arch.exe" .
done
