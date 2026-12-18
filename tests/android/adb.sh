#!/usr/bin/env bash
# Android helper for the AI UX pass (driven by Claude Code via the /run-tests skill).
#
#   tests/android/adb.sh build            (re)build the stage APK (after app changes)
#   tests/android/adb.sh setup            boot emulator (if needed), adb reverse ports, install stage APK
#   tests/android/adb.sh launch           cold-start the app
#   tests/android/adb.sh restart          force-stop + launch ("close and reopen the app")
#   tests/android/adb.sh clear            wipe app data (logged out, fresh install state)
#   tests/android/adb.sh ui               list on-screen elements with text + tap centre (no screenshot needed)
#   tests/android/adb.sh tapText "Text"   tap the first element whose text/content-desc contains Text
#   tests/android/adb.sh tap X Y          tap coordinates
#   tests/android/adb.sh keyboard off|on  hide/show the on-screen keyboard (off by default after setup)
#   tests/android/adb.sh type "text"      type into the focused field
#   tests/android/adb.sh key back|enter|home
#   tests/android/adb.sh swipe up|down|left|right
#   tests/android/adb.sh shot NAME        screenshot → $RUN_DIR/android/shots/NN-NAME.png (prints the path)
#   tests/android/adb.sh url              current WebView URL is not exposed; prints the top activity instead
#
# RUN_DIR must point at the current report folder (tests/reports/<date_time>).
set -euo pipefail

SDK="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb"
EMU="$SDK/emulator/emulator"
AVD="${AVD:-Medium_Phone_API_35}"
PKG="com.amgeljodi.app"
HERE="$(cd "$(dirname "$0")" && pwd)"
APK="$HERE/../../client/amgel-jodi-android/app/build/outputs/apk/stage/app-stage.apk"
# Gradle 8.9 needs Java 17–21 (Android Studio's bundled JBR may be newer). The repo has no
# gradle-wrapper.jar, so use the wrapper's cached distribution directly.
JAVA21="$(/usr/libexec/java_home -v 21 2>/dev/null || /usr/libexec/java_home -v 17)"
GRADLE_VER="$(sed -n 's/.*gradle-\([0-9.]*\)-bin.zip/\1/p' "$HERE/../../client/amgel-jodi-android/gradle/wrapper/gradle-wrapper.properties")"
GRADLE="$(ls -d "$HOME"/.gradle/wrapper/dists/gradle-"$GRADLE_VER"-bin/*/gradle-"$GRADLE_VER"/bin/gradle 2>/dev/null | head -1)"

shots_dir() {
  : "${RUN_DIR:?Set RUN_DIR to the report folder}"
  mkdir -p "$RUN_DIR/android/shots"
  echo "$RUN_DIR/android/shots"
}

dump() {
  "$ADB" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  "$ADB" exec-out cat /sdcard/ui.xml
}

cmd="${1:-}"; shift || true
case "$cmd" in
  build)
    [ -x "$GRADLE" ] || { echo "Gradle $GRADLE_VER not cached; open the Android project once in Android Studio." >&2; exit 1; }
    (cd "$HERE/../../client/amgel-jodi-android" && JAVA_HOME="$JAVA21" "$GRADLE" assembleStage --console=plain -q)
    echo "$APK"
    ;;
  setup)
    if ! "$ADB" get-state >/dev/null 2>&1; then
      echo "Starting emulator $AVD ..."
      nohup "$EMU" -avd "$AVD" -no-snapshot-save -no-boot-anim >/dev/null 2>&1 &
      "$ADB" wait-for-device
      until [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 2; done
    fi
    for p in 3000 3001 3002; do "$ADB" reverse tcp:$p tcp:$p >/dev/null; done
    if [ ! -f "$APK" ]; then
      echo "Building stage APK ..."
      [ -x "$GRADLE" ] || { echo "Gradle $GRADLE_VER not cached; open the Android project once in Android Studio." >&2; exit 1; }
      (cd "$HERE/../../client/amgel-jodi-android" && JAVA_HOME="$JAVA21" "$GRADLE" assembleStage --console=plain -q)
    fi
    "$ADB" install -r -g "$APK" >/dev/null
    "$ADB" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
    # A photo in the gallery for the registration photo-picker flow.
    "$ADB" push "$HERE/fixtures/registration-photo.jpg" /sdcard/Pictures/registration-photo.jpg >/dev/null
    "$ADB" shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE \
      -d file:///sdcard/Pictures/registration-photo.jpg >/dev/null 2>&1 || true
    "$ADB" shell settings put secure show_ime_with_hard_keyboard 0
    echo "Ready: $AVD, ports 3000/3001/3002 reversed, stage APK installed, test photo in gallery."
    ;;
  launch)
    "$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    ;;
  restart)
    "$ADB" shell am force-stop "$PKG"
    "$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
    ;;
  clear)
    "$ADB" shell pm clear "$PKG" >/dev/null
    "$ADB" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
    ;;
  ui)
    dump | python3 -c '
import sys, re, xml.etree.ElementTree as ET
root = ET.fromstring(sys.stdin.read())
for n in root.iter("node"):
    t = (n.get("text") or "").strip(); d = (n.get("content-desc") or "").strip()
    if not (t or d): continue
    m = re.findall(r"\d+", n.get("bounds", ""))
    if len(m) != 4: continue
    x1, y1, x2, y2 = map(int, m)
    flag = "*" if n.get("clickable") == "true" else " "
    print(f"{flag} ({(x1+x2)//2},{(y1+y2)//2}) {t or d}"[:140])
'
    ;;
  tapText)
    needle="$1"
    xy=$(dump | python3 -c '
import sys, re, xml.etree.ElementTree as ET
needle = sys.argv[1].lower()
root = ET.fromstring(sys.stdin.read())
for n in root.iter("node"):
    label = ((n.get("text") or "") + " " + (n.get("content-desc") or "")).lower()
    if needle in label:
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds")))
        print((x1+x2)//2, (y1+y2)//2); break
' "$needle")
    if [ -z "$xy" ]; then echo "NOT FOUND: $needle" >&2; exit 2; fi
    "$ADB" shell input tap $xy
    echo "tapped $needle at $xy"
    ;;
  keyboard)
    # off: hide the on-screen keyboard (typing still works) so it can't cover buttons that
    # uiautomator reports underneath it. on: restore it (use when judging keyboard overlap).
    if [ "${1:-off}" = "off" ]; then "$ADB" shell settings put secure show_ime_with_hard_keyboard 0
    else "$ADB" shell settings put secure show_ime_with_hard_keyboard 1; fi ;;
  tap)   "$ADB" shell input tap "$1" "$2" ;;
  type)  "$ADB" shell input text "$(printf '%s' "$1" | sed 's/ /%s/g')" ;;
  key)
    case "$1" in
      back) "$ADB" shell input keyevent 4 ;;
      enter) "$ADB" shell input keyevent 66 ;;
      home) "$ADB" shell input keyevent 3 ;;
      *) "$ADB" shell input keyevent "$1" ;;
    esac ;;
  swipe)
    case "$1" in
      up)    "$ADB" shell input swipe 540 1700 540 700 300 ;;
      down)  "$ADB" shell input swipe 540 700 540 1700 300 ;;
      left)  "$ADB" shell input swipe 900 1000 180 1000 250 ;;
      right) "$ADB" shell input swipe 180 1000 900 1000 250 ;;
    esac ;;
  shot)
    dir=$(shots_dir)
    n=$(printf "%02d" $(( $(ls "$dir" 2>/dev/null | wc -l) + 1 )))
    f="$dir/$n-${1:-shot}.png"
    "$ADB" exec-out screencap -p > "$f"
    echo "$f"
    ;;
  url)
    "$ADB" shell dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity" ;;
  *)
    sed -n '2,20p' "$0"; exit 1 ;;
esac
