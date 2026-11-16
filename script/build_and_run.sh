#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-run}"
if [[ $# -gt 0 ]]; then shift; fi
LAUNCH_ARGS=("$@")
case "$MODE" in
  run|--debug|debug|--logs|logs|--telemetry|telemetry|--verify|verify|--package|package|--build-only) ;;
  *) printf 'usage: %s [run|--debug|--logs|--telemetry|--verify|--package|--build-only] [--data-dir DIR --library DIR --port N]\n' "$0" >&2; exit 2 ;;
esac
APP_NAME="AstroLibrary"
BUNDLE_ID="com.astrolibrary.local"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
BUILD_DIR="$ROOT_DIR/build/swift"
DIST_DIR="$ROOT_DIR/dist"
APP_BUNDLE="$DIST_DIR/$APP_NAME.app"
APP_CONTENTS="$APP_BUNDLE/Contents"
APP_RESOURCES="$APP_CONTENTS/Resources"
APP_PAYLOAD="$APP_RESOURCES/AstroLibrary"
APP_BINARY="$APP_CONTENTS/MacOS/$APP_NAME"
DMG="$DIST_DIR/$APP_NAME.dmg"
LOG_FILE="$HOME/Library/Logs/AstroLibrary/server.log"
SETTINGS_FILE="$HOME/Library/Application Support/AstroLibrary/settings.json"
PORT_OVERRIDE=""
STAGING_ROOT=""
cleanup_staging() { if [[ -n "$STAGING_ROOT" ]]; then rm -rf "$STAGING_ROOT"; fi; }
trap cleanup_staging EXIT
for ((i=0; i<${#LAUNCH_ARGS[@]}; i++)); do
  case "${LAUNCH_ARGS[$i]}" in
    --data-dir)
      if (( i + 1 < ${#LAUNCH_ARGS[@]} )); then
        SETTINGS_FILE="${LAUNCH_ARGS[$((i+1))]}/settings.json"
        LOG_FILE="${LAUNCH_ARGS[$((i+1))]}/server.log"
      fi ;;
    --port)
      if (( i + 1 < ${#LAUNCH_ARGS[@]} )); then PORT_OVERRIDE="${LAUNCH_ARGS[$((i+1))]}"; fi ;;
  esac
done

bundle_process_status() {
  local found=1 status pattern
  for pattern in "$APP_BINARY" "$APP_CONTENTS/MacOS/astrolibrary-backend serve" "$APP_PAYLOAD/astrolibrary_server.py"; do
    status=0
    pgrep -f "$pattern" >/dev/null || status=$?
    if [[ $status -gt 1 ]]; then return 2; fi
    if [[ $status -eq 0 ]]; then found=0; fi
  done
  return "$found"
}

stop_app() {
  local status=0
  bundle_process_status || status=$?
  if [[ $status -gt 1 ]]; then
    printf '无法检查旧实例状态，已保留现有 App，未尝试停止进程。\n' >&2
    exit 1
  fi
  # Only stop the instance owned by this checkout, never another installed copy.
  pkill -f "$APP_BINARY" >/dev/null 2>&1 || true
  pkill -f "$APP_CONTENTS/MacOS/astrolibrary-backend serve" >/dev/null 2>&1 || true
  # Stop the previous Python helper when upgrading an already running 0.7 app.
  pkill -f "$APP_PAYLOAD/astrolibrary_server.py" >/dev/null 2>&1 || true
  for _ in {1..40}; do
    status=0
    bundle_process_status || status=$?
    if [[ $status -eq 1 ]]; then return; fi
    if [[ $status -gt 1 ]]; then break; fi
    sleep 0.1
  done
  printf '旧实例尚未退出，已保留现有 App；请结束当前任务后重试。\n' >&2
  exit 1
}

build_app() {
  "$ROOT_DIR/script/build_native.sh"
  swift build --scratch-path "$BUILD_DIR" --product "$APP_NAME"
  local build_binary
  build_binary="$(swift build --scratch-path "$BUILD_DIR" --show-bin-path)/$APP_NAME"

  mkdir -p "$DIST_DIR"
  STAGING_ROOT="$(mktemp -d "$DIST_DIR/AstroLibrary-build.XXXXXX")"
  local APP_BUNDLE="$STAGING_ROOT/$APP_NAME.app"
  local APP_CONTENTS="$APP_BUNDLE/Contents"
  local APP_RESOURCES="$APP_CONTENTS/Resources"
  local APP_PAYLOAD="$APP_RESOURCES/AstroLibrary"
  local APP_BINARY="$APP_CONTENTS/MacOS/$APP_NAME"
  mkdir -p "$APP_CONTENTS/MacOS" "$APP_RESOURCES" "$APP_PAYLOAD/web"
  install -m 755 "$build_binary" "$APP_BINARY"
  if cmp -s "$APP_BINARY" "$ROOT_DIR/build/native/astrolibrary"; then
    printf "App binary must be the Swift UI executable, not the backend.\n" >&2
    exit 1
  fi
  cp "$ROOT_DIR/packaging/Info.plist" "$APP_CONTENTS/Info.plist"
  install -m 755 "$ROOT_DIR/build/native/astrolibrary" "$APP_CONTENTS/MacOS/astrolibrary-backend"
  if cmp -s "$APP_BINARY" "$APP_CONTENTS/MacOS/astrolibrary-backend"; then
    printf "App and backend executables must be distinct.\n" >&2
    exit 1
  fi
  "$APP_CONTENTS/MacOS/astrolibrary-backend" --self-test
  cp "$ROOT_DIR/native/THIRD_PARTY.md" "$APP_PAYLOAD/THIRD_PARTY.md"
  mkdir -p "$APP_PAYLOAD/licenses"
  cp "$ROOT_DIR/native/vendor/"*.LICENSE* "$APP_PAYLOAD/licenses/"
  cp -R "$ROOT_DIR/web/." "$APP_PAYLOAD/web/"

  xcrun actool "$ROOT_DIR/macapp/Resources/Assets.xcassets" \
    --compile "$APP_RESOURCES" \
    --platform macosx \
    --minimum-deployment-target 14.0 \
    --app-icon AppIcon \
    --output-partial-info-plist "$DIST_DIR/AppIcon-Info.plist" >/dev/null
  codesign --force --sign - "$APP_CONTENTS/MacOS/astrolibrary-backend" >/dev/null
  codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null
}

open_app() {
  if [[ ${#LAUNCH_ARGS[@]} -gt 0 ]]; then
    /usr/bin/open -n "$APP_BUNDLE" --args "${LAUNCH_ARGS[@]}"
  else
    /usr/bin/open -n "$APP_BUNDLE"
  fi
}

create_dmg() {
  local stage="$DIST_DIR/$APP_NAME-dmg"
  rm -rf "$stage" "$DMG"
  mkdir -p "$stage"
  cp -R "$APP_BUNDLE" "$stage/"
  ln -s /Applications "$stage/Applications"
  hdiutil create -volname "$APP_NAME" -srcfolder "$stage" -ov -format UDZO "$DMG" >/dev/null
  rm -rf "$stage"
  printf 'DMG 已生成：%s\n' "$DMG"
}

build_app

# Packaging and build-only checks must not terminate a user's running session.
case "$MODE" in --package|package|--build-only) ;; *) stop_app ;; esac
process_status=0
bundle_process_status || process_status=$?
if [[ $process_status -ne 1 ]]; then
  # A parallel build is reviewable without replacing the live bundle's resources.
  APP_BUNDLE="$STAGING_ROOT/$APP_NAME.app"
  STAGING_ROOT=""
  printf '保留现有 App（运行中或进程状态未确认），新构建位于：%s\n' "$APP_BUNDLE"
else
  rm -rf "$APP_BUNDLE"
  mv "$STAGING_ROOT/$APP_NAME.app" "$APP_BUNDLE"
fi

case "$MODE" in
  run)
    open_app
    ;;
  --debug|debug)
    if [[ ${#LAUNCH_ARGS[@]} -gt 0 ]]; then
      exec lldb -- "$APP_BINARY" "${LAUNCH_ARGS[@]}"
    else
      exec lldb -- "$APP_BINARY"
    fi
    ;;
  --logs|logs)
    open_app
    mkdir -p "$(dirname "$LOG_FILE")"
    touch "$LOG_FILE"
    exec tail -F "$LOG_FILE"
    ;;
  --telemetry|telemetry)
    open_app
    exec /usr/bin/log stream --info --style compact --predicate "process == \"$APP_NAME\" OR subsystem == \"$BUNDLE_ID\""
    ;;
  --verify|verify)
    open_app
    port="$(/usr/bin/plutil -extract port raw -o - "$SETTINGS_FILE" 2>/dev/null || true)"
    port="${PORT_OVERRIDE:-${port:-8765}}"
    for _ in {1..80}; do
      backend_pid="$(pgrep -f "$APP_CONTENTS/MacOS/astrolibrary-backend serve.*--port $port( |$)" || true)"
      if pgrep -f "$APP_BINARY" >/dev/null && [[ -n "$backend_pid" ]] \
        && /usr/sbin/lsof -nP -a -p "$backend_pid" -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1 \
        && /usr/bin/curl -fsS --max-time 1 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
        printf '%s App 与本地服务验证通过：http://127.0.0.1:%s\n' "$APP_NAME" "$port"
        exit 0
      fi
      sleep 0.25
    done
    printf '%s 启动验证失败；请查看 %s。\n' "$APP_NAME" "$LOG_FILE" >&2
    exit 1
    ;;
  --package|package)
    create_dmg
    ;;
  --build-only)
    printf 'App 已构建：%s\n' "$APP_BUNDLE"
    ;;
  *)
    printf 'usage: %s [run|--debug|--logs|--telemetry|--verify|--package]\n' "$0" >&2
    exit 2
    ;;
esac
