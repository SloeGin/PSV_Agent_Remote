#!/bin/sh
# Hands what Claude Code asks to the hub and prints the answer. Whatever goes wrong, it prints nothing and
# exits with 0: Claude then goes on with its own dialog.
#   claude.sh          an approval or a question: waits for the answer
#   claude.sh event    what a session does now: the hub answers at once
#   claude.sh listen   in the background: ends with 2 and the text on stderr when a message for the session comes
how=${1:-ask}
exec 4>&2 2>/dev/null   # some shells report a program that was ended
dir=${AGENT_REMOTE_DIR:-${HOME:-/nonexistent}/.local/share/agent-remote}
[ -S "$dir/hub.sock" ] && [ -r "$dir/hook.token" ] || exit 0
command -v curl >/dev/null 2>&1 || exit 0

# Which Claude asks: the nearest process above that is no shell.
pid=$PPID
tries=0
while [ "$tries" -lt 6 ]; do
  tries=$((tries + 1))
  line=$(ps -o ppid=,comm= -p "$pid" 2>/dev/null) || { pid=; break; }
  # shellcheck disable=SC2086 # split into the parent's id and the name
  set -- $line
  name=${2##*/}
  case ${name#-} in
    sh|bash|dash|zsh|ksh|fish|busybox) pid=$1 ;;
    *) break ;;
  esac
done

if [ "$how" = event ]; then
  text=$(curl -q -s -f --noproxy '*' --max-time 1 --unix-socket "$dir/hub.sock" -H "@$dir/hook.token" -H 'Content-Type: application/json' \
    -H 'Expect:' -H "X-Pid: $pid" -H "X-Entry: ${CLAUDE_CODE_ENTRYPOINT:-}" --data-binary @- http://hub/event/claude) || exit 0
  [ -z "$text" ] || printf '%s\n' "$text"
  exit 0
fi

if [ "$how" = listen ]; then
  curl=
  answer=
  trap '[ -z "$curl" ] || kill "$curl"; [ -z "$answer" ] || rm -f "${answer:?}"; exit 0' HUP INT TERM
  umask 077
  event=$(cat)
  until=$(($(date +%s) + 43140))
  while [ "$(date +%s)" -lt "$until" ] && { [ -z "$pid" ] || kill -0 "$pid"; } && kill -0 "$PPID"; do
    answer=$(mktemp "$dir/.answer.XXXXXXXX") || exit 0
    # the hub sends something every two seconds, and ends this when Claude is gone. A hub that hangs is left after 20.
    printf '%s' "$event" | curl -q -s -f -N --noproxy '*' --connect-timeout 1 --speed-limit 1 --speed-time 20 \
      --unix-socket "$dir/hub.sock" -H "@$dir/hook.token" -H 'Content-Type: application/json' -H 'Expect:' \
      -H "X-Pid: $pid" -H "X-Entry: ${CLAUDE_CODE_ENTRYPOINT:-}" --data-binary @- http://hub/listen/claude >"$answer" 4>&- &
    curl=$!
    wait "$curl"
    rc=$?
    curl=
    if [ "$rc" -eq 0 ]; then
      # empty lines first are signs of life; without a text the session has another listener, or is over
      if grep -q . "$answer"; then sed -n '/./,$p' "$answer" >&4; rm -f "${answer:?}"; exit 2; fi
      rm -f "${answer:?}"
      exit 0
    fi
    rm -f "${answer:?}"
    answer=
    sleep 5 4>&- &
    wait "$!"   # a signal is heard at once
  done
  exit 0
fi

exec 4>&-   # whatever outlives this script must not keep its output open: Claude would refuse the answer
curl=
watch=
answer=
trap '[ -z "$curl" ] || kill "$curl" 2>/dev/null; [ -z "$watch" ] || kill "$watch" 2>/dev/null; [ -z "$answer" ] || rm -f "${answer:?}"; exit 0' HUP INT TERM
umask 077
answer=$(mktemp "$dir/.answer.XXXXXXXX" 2>/dev/null) || exit 0
exec 3<&0   # a program in the background has no input of its own
curl -q -s -f -N --noproxy '*' --connect-timeout 1 --max-time 245 \
  --unix-socket "$dir/hub.sock" -H "@$dir/hook.token" -H 'Content-Type: application/json' -H 'Expect:' \
  -H "X-Terminal: ${HC_TERMINAL_ID:-}" -H "X-Bot-Chat: ${ORCA_AGENT_SESSION_ID:-}" -H "X-Pid: $pid" -H "X-Entry: ${CLAUDE_CODE_ENTRYPOINT:-}" \
  --data-binary @- http://hub/ask/claude <&3 >"$answer" 2>/dev/null &
curl=$!
# Claude may end only the shell around this script: then nobody waits for the answer any more.
# The hub sends something every second. After three without, it hangs: curl's own limit would take three times as long.
(
  trap 'exit 0' TERM
  had=0
  quiet=0
  while [ "$quiet" -lt 3 ]; do
    sleep 1
    kill -0 "$curl" 2>/dev/null || exit 0
    kill -0 "$PPID" 2>/dev/null || break
    [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null || break
    has=$(wc -c <"$answer") || exit 0
    if [ "$has" -eq "$had" ]; then quiet=$((quiet + 1)); else quiet=0; had=$has; fi
  done
  kill "$curl"
) </dev/null >/dev/null 2>&1 3<&- &
watch=$!
# in the background, so that a signal is heard at once
wait "$curl"
rc=$?
kill "$watch" 2>/dev/null
if [ "$rc" -eq 0 ]; then
  text=$(cat "$answer")
  # empty lines are the hub's signs of life; the answer is one line, the last
  text=${text##*
}
  [ -z "$text" ] || printf '%s\n' "$text"
fi
rm -f "${answer:?}"
exit 0
