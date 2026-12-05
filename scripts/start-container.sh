#!/bin/sh
set -eu

if [ "${HELIOS_REQUIRE_SITE_PROXY:-0}" = "1" ] && [ -z "${HELIOS_SITE_PROXY_TOKEN:-}" ]; then
    echo 'HELIOS_SITE_PROXY_TOKEN must be set for this deployment.' >&2
    exit 1
fi

if [ "$(id -u)" -eq 0 ]; then
    HELIOS_DATA_DIR=$(realpath -m -- "${HELIOS_DATA_DIR:-/var/lib/helios}")
    export HELIOS_DATA_DIR
    if [ ! -d "$HELIOS_DATA_DIR" ] || ! gosu helios test -w "$HELIOS_DATA_DIR"; then
        case "$HELIOS_DATA_DIR" in
            /var/lib/helios|/var/lib/helios/*)
                mkdir -p -- "$HELIOS_DATA_DIR"
                chown --no-dereference helios:helios "$HELIOS_DATA_DIR"
                ;;
        esac
    fi
    if [ ! -d "$HELIOS_DATA_DIR" ] || ! gosu helios test -w "$HELIOS_DATA_DIR" || ! gosu helios test -x "$HELIOS_DATA_DIR"; then
        echo 'HELIOS_DATA_DIR must be a directory writable by UID 10001.' >&2
        exit 1
    fi
    exec gosu helios "$@"
fi

exec "$@"
