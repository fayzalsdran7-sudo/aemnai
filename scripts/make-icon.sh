#!/usr/bin/env bash
# Runs inside projects/<id> after "flutter pub get": turns the user's image into the launcher icon.
set -u
[ -f assets/icon.jpg ] || exit 0
if ! (convert assets/icon.jpg -resize 1024x1024^ -gravity center -extent 1024x1024 assets/icon.png || magick assets/icon.jpg -resize 1024x1024^ -gravity center -extent 1024x1024 assets/icon.png); then
  sed -i 's#assets/icon.png#assets/icon.jpg#' pubspec.yaml
fi
dart run flutter_launcher_icons
