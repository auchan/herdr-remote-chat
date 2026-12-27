# Finds the session log of an agent, waits until there is something new in it, and prints that.
# Runs on other machines, so it sticks to what every Unix has.
provider=$1 pid=$2 folder=$3 cwd=$4 name=$5 since=$6 turn=$7 manual=$8
had_kind=$9 had_log=${10} had=${11} window=${12} rounds=${13}

written() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0; }

# The agent may be the child of what it was started through.
family() {
  kids=$(pgrep -P "$pid" 2>/dev/null)
  echo $pid $kids $(for k in $kids; do pgrep -P "$k" 2>/dev/null; done)
}

# What it has open.
held() {
  for p in $(family); do
    if [ -d "/proc/$p" ]; then ls -l "/proc/$p/fd" 2>/dev/null | sed -n 's/.* -> //p'
    else lsof -Fn -p "$p" 2>/dev/null | sed -n 's/^n//p'; fi
  done | sort -u
}

# The first of the logs listed, but for helpers such as the reviewer of approvals, and, given a
# folder, those of others.
main_thread() {
  while IFS= read -r f; do
    first=$(head -n 1 "$f" 2>/dev/null)
    case $first in *'"source":{"subagent"'*) continue ;; esac
    [ -z "$1" ] || case $first in *"\"cwd\":\"$1\""*) ;; *) continue ;; esac
    printf '%s\n' "$f"
    return
  done
}

newest() {
  while IFS= read -r f; do printf '%s %s\n' "$(written "$f")" "$f"; done | sort -rn | sed 's/^[0-9]* //'
}

is() { [ -n "$2" ] && [ -f "$2" ] && kind=$1 && log=$2; }

find_log() {
  kind= log=
  is manual "$manual" && return
  case $provider in
  claude-code)
    id=$(for p in $(family); do
      sed -n 's/.*"sessionId" *: *"\([^"]*\)".*/\1/p' "$HOME/.claude/sessions/$p.json" 2>/dev/null
    done | head -n 1)
    if [ -n "$id" ]; then
      for f in "$HOME"/.claude/projects/*/"$id.jsonl"; do is exact "$f" && return; done
      # It hasn't written it down yet.
      kind=new
      return
    fi
    guess=$(ls -t "$HOME/.claude/projects/$folder"/*.jsonl 2>/dev/null | head -n 1)
    ;;
  codex)
    is exact "$(held | grep '/\.codex/sessions/.*\.jsonl$' | newest | main_thread)" && return
    # With its daemon, that has the log open. But the title has the thread's name.
    if [ -n "$name" ]; then
      id=$(grep -F "\"thread_name\":\"$name\"" "$HOME/.codex/session_index.jsonl" 2>/dev/null | tail -n 1 |
        sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
      [ -n "$id" ] && is exact "$(find "$HOME/.codex/sessions" -name "*$id*.jsonl" 2>/dev/null | main_thread "$cwd")" && return
    fi
    guess=$(find "$HOME/.codex/sessions" -name '*.jsonl' -mtime -30 2>/dev/null | newest | head -n 40 | main_thread "$cwd")
    ;;
  antigravity)
    id=$(held | sed -n 's|.*/\.gemini/antigravity-cli/presence/\(.*\)\.lock$|\1|p' | head -n 1)
    [ -n "$id" ] && is exact "$HOME/.gemini/antigravity-cli/brain/$id/.system_generated/logs/transcript.jsonl"
    return
    ;;
  pi)
    # It names no file, but it has written to it since the terminal was opened.
    count=0 guess=
    logs=$(ls -t "$HOME/.pi/agent/sessions/$folder"/*.jsonl 2>/dev/null | head -n 20)
    while IFS= read -r f; do
      [ -n "$f" ] && [ "$(written "$f")" -ge "$since" ] || continue
      count=$((count + 1))
      [ -n "$guess" ] || guess=$f
      [ -n "$name" ] && grep '"type":"session_info"' "$f" | tail -n 1 | grep -qF "\"name\":\"$name\"" && is exact "$f" && return
    done <<END
$logs
END
    [ "$count" -eq 1 ] && [ "$since" -gt 0 ] && is exact "$guess" && return
    ;;
  esac
  # Before its first turn an agent has written nothing: the folder's newest session is another's.
  [ "$turn" -gt 0 ] && is directory "$guess"
  # Codex changes its title while it asks something.
  [ "$had_kind" = exact ] && [ -n "$log" ] && [ "$log" = "$had_log" ] && kind=exact
}

n=0
while :; do
  if [ $((n % 4)) -eq 0 ]; then
    find_log
    if [ -z "$kind" ]; then if [ "$turn" -gt 0 ]; then kind=none; else kind=new; fi; fi
  fi
  start=0 size=0
  if [ -n "$log" ]; then
    size=$(($(wc -c <"$log")))
    if [ "$log" = "$had_log" ] && [ "$size" -ge "$had" ] && [ $((size - had)) -le "$window" ]; then start=$had
    elif [ "$size" -gt "$window" ]; then start=$((size - window)); fi
  fi
  [ "$kind" = "$had_kind" ] && [ "$log" = "$had_log" ] && [ "$size" -eq "$had" ] && [ "$n" -lt "$rounds" ] || break
  n=$((n + 1))
  sleep 0.5
done
printf '%s\t%s\t%s\n' "$kind" "$start" "$log"
[ "$size" -gt "$start" ] && tail -c "+$((start + 1))" "$log" | head -c $((size - start))
exit 0
