#!/usr/bin/env bash
# Điều khiển Coding Support Overlay cho phỏng vấn: start / stop / restart / status.
# An toàn: chỉ tắt Electron/capture helper/dev server của thư mục này, không đụng Cursor Bridge (:3799).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ELECTRON_BIN="$ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
AUDIO_HELPER="$ROOT/bin/system-audio-capture"
BRIDGE_PORT=3799
DEV_PORT=5173
LOG_DIR="$HOME/Library/Logs/coding-support-overlay"

say() { printf '%s\n' "$*"; }
die() { printf 'Lỗi: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Cách dùng: $(basename "$0") <start|stop|restart|status> [--prod] [--hidden]

  start      Chạy overlay (mặc định dev: npm run dev). Dừng bằng nút ✕ Thoát hoặc Ctrl+C.
  stop       Thoát sạch overlay, dev server và audio helper của thư mục này.
  restart    stop rồi start (mặc định dev).
  status     Xem overlay, cổng dev 5173, Bridge Cursor :3799 và cấu hình .env.

Tùy chọn:
  --prod     Dùng bản build production (npm run build + npm start) thay vì dev.
  --hidden   Khởi động ẩn cửa sổ (bật lại bằng shortcut hoặc click Dock).
  --bg       Chạy nền, trả lại terminal; log ở ~/Library/Logs/coding-support-overlay/.
EOF
}

# ---- Tiến trình thuộc project này -----------------------------------------

# Chỉ khớp tiến trình Electron chính có command bắt đầu bằng binary trong repo.
overlay_electron_pids() {
  ps -axww -o pid=,stat=,command= | while read -r pid stat cmd; do
    case "$stat" in Z*) continue ;; esac
    case "$cmd" in
      "$ELECTRON_BIN"*) printf '%s\n' "$pid" ;;
    esac
  done
}

audio_helper_pids() {
  ps -axww -o pid=,stat=,command= | while read -r pid stat cmd; do
    case "$stat" in Z*) continue ;; esac
    case "$cmd" in
      "$AUDIO_HELPER"*) printf '%s\n' "$pid" ;;
    esac
  done
}

port_pids() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u || true
}

port_listening() {
  [ -n "$(port_pids "$1")" ]
}

pid_cwd() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | awk '/^n/ { sub(/^n/, ""); print; exit }'
}

is_project_pid() {
  local pid="$1" cwd cmd
  cwd="$(pid_cwd "$pid" 2>/dev/null || true)"
  [ "$cwd" = "$ROOT" ] && return 0
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  case "$cmd" in
    *"$ROOT"*) return 0 ;;
  esac
  return 1
}

wait_pids_gone() {
  local i=0 limit="$1" pids
  shift
  while [ "$i" -lt "$limit" ]; do
    pids="$("$@" 2>/dev/null || true)"
    [ -z "$pids" ] && return 0
    sleep 0.2
    i=$((i + 1))
  done
  return 1
}

# ---- Dừng sạch -------------------------------------------------------------

stop_dev_port() {
  local pids pid killable i
  pids="$(port_pids "$DEV_PORT")"
  [ -z "$pids" ] && return 0
  killable=""
  for pid in $pids; do
    if is_project_pid "$pid"; then
      killable="$killable $pid"
    fi
  done
  if [ -z "$killable" ]; then
    say "Cảnh báo: cổng $DEV_PORT đang do tiến trình khác dùng; không tự tắt."
    return 0
  fi
  say "Giải phóng cổng dev $DEV_PORT (PID:$killable)..."
  # shellcheck disable=SC2086
  kill -TERM $killable 2>/dev/null || true
  i=0
  while [ "$i" -lt 25 ] && [ -n "$(port_pids "$DEV_PORT")" ]; do
    sleep 0.2
    i=$((i + 1))
  done
  if [ -n "$(port_pids "$DEV_PORT")" ]; then
    # shellcheck disable=SC2086
    kill -KILL $killable 2>/dev/null || true
    sleep 0.3
  fi
}

stop_overlay() {
  local pids

  pids="$(overlay_electron_pids)"
  if [ -n "$pids" ]; then
    say "Đang tắt overlay sạch sẽ (chờ lưu transcript, tối đa ~12s)..."
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    if ! wait_pids_gone 60 overlay_electron_pids; then
      pids="$(overlay_electron_pids)"
      say "Overlay chưa thoát sau 12s; buộc dừng (SIGKILL)."
      # shellcheck disable=SC2086
      kill -KILL $pids 2>/dev/null || true
      sleep 0.5
    fi
  else
    say "Overlay không chạy."
  fi

  # electron-vite thường tự thoát khi Electron con thoát; chờ một nhịp ngắn.
  local i=0
  while [ "$i" -lt 10 ] && [ -n "$(port_pids "$DEV_PORT")" ]; do
    sleep 0.2
    i=$((i + 1))
  done
  stop_dev_port

  pids="$(audio_helper_pids)"
  if [ -n "$pids" ]; then
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null || true
    if ! wait_pids_gone 15 audio_helper_pids; then
      pids="$(audio_helper_pids)"
      # shellcheck disable=SC2086
      kill -KILL $pids 2>/dev/null || true
      sleep 0.2
    fi
    say "Đã giải phóng audio helper còn sót."
  fi

  if port_listening "$BRIDGE_PORT"; then
    say "Bridge Cursor :$BRIDGE_PORT vẫn chạy (giữ nguyên, không tắt)."
  fi
  if [ -z "$(overlay_electron_pids)" ]; then
    say "Đã dừng overlay."
  else
    die "Vẫn còn tiến trình overlay: $(overlay_electron_pids | tr '\n' ' ')"
  fi
}

# ---- Khởi động -------------------------------------------------------------

ensure_prerequisites() {
  if [ ! -x "$ELECTRON_BIN" ]; then
    die "Chưa cài dependencies. Chạy trước: cd \"$ROOT\" && npm install"
  fi

  if [ ! -f .env ]; then
    cp .env.example .env
    chmod 600 .env 2>/dev/null || true
    say "Đã tạo .env từ .env.example (quyền 600). Hãy điền SPEECHMATICS_API_KEY trước khi họp."
  else
    chmod 600 .env 2>/dev/null || true
  fi

  local backend
  backend="$(grep -E '^[[:space:]]*MEETING_STT_BACKEND[[:space:]]*=' .env | tail -1 | cut -d= -f2- | tr -d "[:space:]\"'" || true)"
  if [ "${backend:-speechmatics}" != "legacy" ]; then
    if ! grep -Eq '^[[:space:]]*SPEECHMATICS_API_KEY[[:space:]]*=[[:space:]]*[^[:space:]#]+' .env; then
      say "Cảnh báo: SPEECHMATICS_API_KEY trong .env đang trống — Meeting STT sẽ không chạy."
    fi
  fi

  if ! port_listening "$BRIDGE_PORT"; then
    say "Cảnh báo: Cursor Bridge :$BRIDGE_PORT chưa chạy. Mở Cursor (extension Coding Support Bridge) rồi thử lại; overlay vẫn mở được nhưng Meeting/Answer sẽ lỗi."
  fi
}

start_app() {
  local mode="$1" hidden="$2" bg="$3" pids pid log started i
  ensure_prerequisites

  pids="$(overlay_electron_pids)"
  if [ -n "$pids" ]; then
    die "Overlay đang chạy sẵn (PID: $(echo $pids)). Dùng '$0 restart' hoặc '$0 stop' trước."
  fi

  pids="$(port_pids "$DEV_PORT")"
  if [ -n "$pids" ]; then
    local owned=""
    for pid in $pids; do
      if is_project_pid "$pid"; then owned="$owned $pid"; fi
    done
    if [ -n "$owned" ]; then
      die "Cổng dev $DEV_PORT còn do dev server cũ giữ (PID:$owned). Chạy '$0 stop' rồi thử lại."
    fi
    if [ "$mode" = "dev" ]; then
      die "Cổng dev $DEV_PORT đang bị tiến trình khác dùng (PID: $(echo $pids)). Giải phóng nó hoặc dùng '$0 start --prod'."
    fi
  fi

  if [ "$mode" = "prod" ]; then
    [ -f out/main/index.js ] || say "Chưa thấy bản build cũ; sẽ build trước khi chạy."
    say "Đang build bản production..."
    npm run build
    say "Khởi động overlay (production). Thoát bằng nút ✕ Thoát hoặc Ctrl+C."
    if [ "$bg" = true ]; then
      mkdir -p "$LOG_DIR"
      log="$LOG_DIR/overlay-$(date +%Y%m%d-%H%M%S).log"
      if [ "$hidden" = true ]; then
        nohup npm start -- --hidden >>"$log" 2>&1 &
      else
        nohup npm start >>"$log" 2>&1 &
      fi
    elif [ "$hidden" = true ]; then
      exec npm start -- --hidden
    else
      exec npm start
    fi
  else
    say "Khởi động overlay (dev). Thoát bằng nút ✕ Thoát hoặc Ctrl+C."
    if [ "$bg" = true ]; then
      mkdir -p "$LOG_DIR"
      log="$LOG_DIR/overlay-$(date +%Y%m%d-%H%M%S).log"
      if [ "$hidden" = true ]; then
        nohup npm run dev -- -- --hidden >>"$log" 2>&1 &
      else
        nohup npm run dev >>"$log" 2>&1 &
      fi
    elif [ "$hidden" = true ]; then
      exec npm run dev -- -- --hidden
    else
      exec npm run dev
    fi
  fi

  if [ "$bg" = true ]; then
    started=$!
    i=0
    while [ "$i" -lt 60 ] && [ -z "$(overlay_electron_pids)" ]; do
      sleep 0.5
      i=$((i + 1))
    done
    if [ -z "$(overlay_electron_pids)" ]; then
      if kill -0 "$started" 2>/dev/null; then
        say "Đã chạy nền (PID $started) nhưng Electron chưa sẵn sàng sau 30s; xem log: $log"
      else
        die "Không khởi động được; xem log: $log"
      fi
    else
      say "Đã chạy nền (PID $started). Log: $log"
    fi
    say "Theo dõi: tail -f \"$log\""
    say "Tắt: $(basename "$0") stop"
  fi
}

# ---- Trạng thái ------------------------------------------------------------

status() {
  local pids
  pids="$(overlay_electron_pids)"
  if [ -n "$pids" ]; then
    say "Overlay Electron : ĐANG CHẠY (PID: $(echo $pids))"
  else
    say "Overlay Electron : chưa chạy"
  fi

  local devp="$pids"
  devp="$(port_pids "$DEV_PORT")"
  if [ -n "$devp" ]; then
    local kind="khác"
    local pid
    for pid in $devp; do
      if is_project_pid "$pid"; then kind="overlay dev server"; fi
    done
    say "Cổng dev $DEV_PORT   : đang nghe (PID: $(echo $devp) · $kind)"
  else
    say "Cổng dev $DEV_PORT   : trống"
  fi

  if port_listening "$BRIDGE_PORT"; then
    local token resp
    token="$(cat "$HOME/.coding-support-bridge/token" 2>/dev/null || true)"
    resp="$(curl -sS --max-time 2 -H "X-Bridge-Token: $token" "http://127.0.0.1:$BRIDGE_PORT/ping" 2>/dev/null || true)"
    if [ -n "$resp" ]; then
      node -e '
        try {
          const j = JSON.parse(process.argv[1]);
          if (j.ok === false || j.error) { console.log("Bridge :3799      : LỖI - " + (j.error || "unauthorized")); process.exit(2) }
          const ok = j.hasKey && j.verified;
          console.log(`Bridge :3799      : ${ok ? "OK" : "CHƯA VERIFY"} · ${j.provider || "?"} · ${j.model || "?"} · verified=${j.verified ? "yes" : "no"}`);
          if (!ok) console.log("                    → Mở overlay/Provider Setup, chạy Test Connection.");
        } catch { console.log("Bridge :3799      : phản hồi /ping không đọc được"); process.exit(2) }
      ' "$resp" || true
    else
      say "Bridge :$BRIDGE_PORT      : có listener nhưng /ping không phản hồi (sai token hoặc bản Bridge cũ?)."
    fi
  else
    say "Bridge :$BRIDGE_PORT      : CHƯA CHẠY → mở Cursor + extension Coding Support Bridge"
  fi

  if [ -f .env ]; then
    local backend
    backend="$(grep -E '^[[:space:]]*MEETING_STT_BACKEND[[:space:]]*=' .env | tail -1 | cut -d= -f2- | tr -d "[:space:]\"'" || true)"
    if [ "${backend:-speechmatics}" != "legacy" ]; then
      if grep -Eq '^[[:space:]]*SPEECHMATICS_API_KEY[[:space:]]*=[[:space:]]*[^[:space:]#]+' .env; then
        say ".env               : có (SPEECHMATICS_API_KEY đã điền)"
      else
        say ".env               : có nhưng SPEECHMATICS_API_KEY trống"
      fi
    else
      say ".env               : có (MEETING_STT_BACKEND=legacy)"
    fi
  else
    say ".env               : chưa có (sẽ copy từ .env.example khi start)"
  fi

  if [ -f out/main/index.js ]; then
    say "Bản build out/     : có"
  else
    say "Bản build out/     : chưa có (chỉ cần cho start --prod)"
  fi
}

# ---- CLI -------------------------------------------------------------------

cmd="${1:-}"
if [ -n "$cmd" ]; then shift; fi

mode="dev"
hidden="false"
bg="false"
for arg in "$@"; do
  case "$arg" in
    --prod) mode="prod" ;;
    --hidden) hidden="true" ;;
    --bg) bg="true" ;;
    -h|--help) usage; exit 0 ;;
    *) die "Tham số không hỗ trợ: $arg (xem --help)" ;;
  esac
done

case "$cmd" in
  start) start_app "$mode" "$hidden" "$bg" ;;
  stop) stop_overlay ;;
  restart)
    stop_overlay
    start_app "$mode" "$hidden" "$bg"
    ;;
  status) status ;;
  ""|-h|--help|help) usage ;;
  *) die "Lệnh không hỗ trợ: $cmd (xem --help)" ;;
esac
