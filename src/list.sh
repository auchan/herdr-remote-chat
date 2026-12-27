# The newest session logs of an agent: of each, after a mark, its time and path in the home folder,
# and the records that name it. Runs on other machines, see follow.sh.
provider=$1 folder=$2
cd || exit
case $provider in
claude-code) set -- .claude/projects/${folder:-*}/*.jsonl ;;
codex) set -- .codex/sessions/*/*/*/*.jsonl ;;
antigravity) set -- .gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl ;;
pi) set -- .pi/agent/sessions/${folder:-*}/*.jsonl ;;
esac
pwd
if [ "$provider" = codex ] && [ -f .codex/session_index.jsonl ]; then
  printf '\036%s\t%s\n' 0 .codex/session_index.jsonl
  cat .codex/session_index.jsonl
fi
ls -t -- "$@" 2>/dev/null | head -n 100 | while IFS= read -r f; do
  printf '\036%s\t%s\n' "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")" "$f"
  {
    head -n 1 "$f"
    if [ "$provider" = claude-code ] || [ "$provider" = pi ]; then
      head -c 262144 "$f" | grep -E '"(type|role)":"user"' | head -n 5
      tail -c 262144 "$f" | grep -E '"type":"(custom-title|ai-title|session_info)"' | tail -n 3
    fi
  } | awk 'length($0) < 200000'
done
exit 0
