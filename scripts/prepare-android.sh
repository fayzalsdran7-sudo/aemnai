#!/usr/bin/env bash
# Runs inside projects/<id> after "flutter create": app name, INTERNET permission.
set -u
M=android/app/src/main/AndroidManifest.xml
APP_NAME="$(head -n1 app_name.txt 2>/dev/null | perl -CSD -pe 's/[^\p{L}\p{N} _.-]//g')"
if [ -n "$APP_NAME" ]; then
  APP_NAME="$APP_NAME" perl -pi -e 's/android:label="[^"]*"/android:label="$ENV{APP_NAME}"/' "$M"
fi
grep -q 'android.permission.INTERNET' "$M" || perl -pi -e 's|<application|<uses-permission android:name="android.permission.INTERNET"/>\n    <application|' "$M"
echo "label=[$APP_NAME]"
