# Source after changing directory to the repository root.
stage_project=${PULSEFLOW_STAGE_PROJECT:-pulseflow-staging}
case "$stage_project" in
  pulseflow-staging) stage_dir=.local/staging; stage_env=.env.staging ;;
  pulseflow-staging-ci-*) n=${stage_project#pulseflow-staging-ci-}; case "$n" in ''|*[!0-9]*) exit 2;; esac; stage_dir=".local/$stage_project"; stage_env="$stage_dir/env" ;;
  *) echo "Refusing non-staging project" >&2; exit 2 ;;
esac
export STAGE_DIR="$stage_dir"
