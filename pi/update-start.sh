#!/usr/bin/env bash
# Starts "parrafraktor update" for the Stream Deck (system menu, key Update).
#
# pi/setup.sh --net-code copies this file to /usr/local/sbin/parrafraktor-update-start (owned by
# root, only root may change it) and fills in the placeholder. The service may call exactly
#   /usr/local/sbin/parrafraktor-update-start start
# via sudo (server/src/update.ts). It takes no input from the service.
#
# Note: the update itself runs the repository's code as root (apt, setup.sh --refresh); that is
# how "parrafraktor update" works anyway. This helper only lets the service start it.
set -euo pipefail

PARRAFRAKTOR="@BIN@"

[ "${1:-}" = start ] || { echo "usage: $0 start" >&2; exit 2; }
[ "$(id -u)" -eq 0 ] || { echo "root only" >&2; exit 1; }

# Protected Pi: turns the protection off and reboots, the update continues after the boot.
# Writable Pi: starts parrafraktor-update.service in the background. Either way it returns soon.
exec "$PARRAFRAKTOR" update </dev/null
