#!/bin/sh
set -eu

source_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
app="$source_dir/.build/StudyCalendar.app"
mkdir -p "$app/Contents/MacOS"
cp "$source_dir/Info.plist" "$app/Contents/Info.plist"
arch=$(uname -m)
xcrun swiftc -parse-as-library -target "$arch-apple-macosx14.0" -module-cache-path "$source_dir/.build/module-cache" \
  "$source_dir/Bridge.swift" -o "$app/Contents/MacOS/study-calendar"
codesign --force --sign - "$app"
