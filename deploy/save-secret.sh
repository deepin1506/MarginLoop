#!/usr/bin/env bash
# Saves the app passcode, the Gemini key or another agent's key in Google Secret Manager.
# What you type is never shown, written to a file or put on a command line.
#
#   bash deploy/save-secret.sh passcode PROJECT_ID
#   bash deploy/save-secret.sh gemini-key PROJECT_ID
#   bash deploy/save-secret.sh triage-key PROJECT_ID
#   bash deploy/save-secret.sh drilldown-key PROJECT_ID
#   bash deploy/save-secret.sh azure-speech-key PROJECT_ID
set -euo pipefail

kind="${1:-}"; project="${2:-}"
case "$kind" in
  passcode)   name=app-passcode;   label="passcode";   min=12 ;; # same minimum as apps/server/src/auth.ts
  gemini-key) name=gemini-api-key; label="Gemini key"; min=20 ;;
  triage-key) name=triage-agent-key; label="TriageAgent key"; min=16 ;;
  drilldown-key) name=drilldown-key; label="Drilldown key"; min=24 ;;
  azure-speech-key) name=azure-speech-key; label="Azure Speech key"; min=24 ;;
  *) echo "Usage: bash deploy/save-secret.sh passcode|gemini-key|triage-key|drilldown-key|azure-speech-key PROJECT_ID"; exit 2 ;;
esac
[ -n "$project" ] || { echo "Add your project ID at the end."; exit 2; }
gcloud="${GCLOUD:-$(command -v gcloud || echo "$HOME/google-cloud-sdk/bin/gcloud")}"
app="serviceAccount:marginloop-app@$project.iam.gserviceaccount.com"

echo "Nothing appears while you type or paste. That's normal."
read -rsp "Your $label, then Enter: " value; echo
if [ "${#value}" -lt "$min" ]; then echo "Not saved: it needs at least $min characters."; exit 1; fi
if [ "$kind" = passcode ]; then
  read -rsp "The same passcode again: " again; echo
  [ "$value" = "$again" ] || { echo "Not saved: the two didn't match."; exit 1; }
fi

if "$gcloud" secrets describe "$name" --project="$project" >/dev/null 2>&1; then
  printf '%s' "$value" | "$gcloud" secrets versions add "$name" --project="$project" --data-file=- --quiet >/dev/null
else
  printf '%s' "$value" | "$gcloud" secrets create "$name" --project="$project" --replication-policy=automatic --data-file=- --quiet >/dev/null
fi
unset value again

# Only the app's own identity gets to read it.
"$gcloud" secrets add-iam-policy-binding "$name" --project="$project" --member="$app" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
echo "Saved your $label."
