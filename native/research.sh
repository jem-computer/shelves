#!/bin/sh
set -eu
mkdir -p .scratch/Modules
inc="$(xcode-select -p)/usr/include/swift"
set --
if grep -qs 'module SwiftBridging' "$inc/module.modulemap" && grep -qs 'module SwiftBridging' "$inc/bridging.modulemap"; then
  touch .scratch/empty.modulemap
  echo '{"version":0,"roots":[{"type":"file","name":"'"$inc"'/module.modulemap","external-contents":"'"$PWD"'/.scratch/empty.modulemap"}]}' > .scratch/overlay.json
  set -- -vfsoverlay "$PWD/.scratch/overlay.json"
fi
swiftc "$@" -module-cache-path "$PWD/.scratch/Modules" -O native/Research.swift -o .scratch/shelves-research
swiftc "$@" -module-cache-path "$PWD/.scratch/Modules" -O native/OCR.swift -o .scratch/shelves-ocr-new
mv .scratch/shelves-ocr-new .scratch/shelves-ocr
