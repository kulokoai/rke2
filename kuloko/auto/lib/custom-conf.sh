#!/usr/bin/env bash
# Load KEY=value site overrides from auto/custom.conf (or CUSTOM_CONF path).
# Only sets variables that are not already exported — so:
#   FOO=1 ./auto/deploy.sh          → FOO=1 wins over custom.conf
#   custom.conf sets FOO=2          → FOO=2 wins over deploy.sh defaults
#   neither                         → deploy.sh ${FOO:-default} applies
#
# Blank lines and lines starting with # are ignored. Inline # is not supported
# in values (use quotes if you ever need a literal # in a value).

rag_load_custom_conf() {
  local conf_path="${1:-}"
  [[ -n "$conf_path" && -f "$conf_path" ]] || return 0

  echo "  Loading site overrides: $conf_path"
  local line key val
  while IFS= read -r line || [[ -n "$line" ]]; do
    # Strip CR (Windows-edited files on Linux deploy host).
    line="${line%$'\r'}"
    # Trim leading whitespace.
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" != *=* ]] && continue

    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    key="${key#"${key%%[![:space:]]*}"}"
    val="${val#"${val%%[![:space:]]*}"}"
    # And trailing: "KEY=true " once crash-looped kuloko-api on QA (pydantic
    # will not read "true " as a boolean). An invisible space must never
    # decide whether the box starts.
    val="${val%"${val##*[![:space:]]}"}"
    # Optional double/single quotes around value.
    if [[ "$val" == \"*\" && "$val" == *\" ]]; then
      val="${val:1:${#val}-2}"
    elif [[ "$val" == \'*\' && "$val" == *\' ]]; then
      val="${val:1:${#val}-2}"
    fi

    if [[ -z "${!key+x}" ]]; then
      export "$key=$val"
    fi
  done < "$conf_path"
}
