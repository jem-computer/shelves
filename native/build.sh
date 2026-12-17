#!/bin/sh
set -eu
app=Shelves.app/Contents
mkdir -p "$app/MacOS" "$app/Resources" .scratch/Modules
cp native/Info.plist "$app/Info.plist"
cp LICENSE THIRD_PARTY.md dist/THIRD_PARTY_NOTICES.txt "$app/Resources/"
plutil -insert ShelvesNode -string "$(command -v node)" "$app/Info.plist"
# Some Command Line Tools upgrades leave two declarations of SwiftBridging.
# Mask the obsolete module map for this compiler invocation only.
. native/research.sh
swiftc "$@" -parse-as-library -module-cache-path "$PWD/.scratch/Modules" -target "$(uname -m)-apple-macosx14.0" -O native/Shelves.swift -o "$app/MacOS/Shelves"
node --input-type=module <<'JS'
import sharp from 'sharp'
import {mkdir,readFile} from 'node:fs/promises'
const dir=".scratch/Shelves.iconset"
await mkdir(dir,{recursive:true})
const mark=(await readFile("public/mark.svg","utf8")).replace("viewBox","x='227' y='227' width='570' height='570' viewBox")
const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect x="80" y="80" width="864" height="864" rx="198" fill="#f1eedc"/>'+mark+'</svg>')
for(const size of [16,32,128,256,512]) for(const scale of [1,2]){
  await sharp(svg).resize(size*scale).png().toFile(dir+'/icon_'+size+'x'+size+(scale===1?'':'@2x')+'.png')
}
JS
iconutil -c icns .scratch/Shelves.iconset -o "$app/Resources/Shelves.icns"
codesign --force --sign - Shelves.app
