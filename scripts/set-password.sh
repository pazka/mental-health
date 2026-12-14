#!/usr/bin/env bash
# set-password.sh ENV_FILE: asks for the owner's password (hidden, twice) and writes its scrypt hash
# as APP_PASSWORD_HASH in ENV_FILE (box contract rule 9: no agent ever sees the password).
# Uses node from the app image (nothing is installed on the box):
#   sudo bash scripts/set-password.sh /srv/mental-health/mental-health.env
set -euo pipefail
ENV_FILE=${1:?usage: set-password.sh ENV_FILE}
IMAGE=${IMAGE:-$(grep -E '^APP_IMAGE=' "$ENV_FILE" | cut -d= -f2- | tr -d "'\"")}
read -r -s -p "Mot de passe : " p1; echo
read -r -s -p "Encore une fois : " p2; echo
[ "$p1" = "$p2" ] || { echo "Les deux saisies diffèrent." >&2; exit 1; }
[ ${#p1} -ge 12 ] || { echo "12 caractères minimum." >&2; exit 1; }
hash=$(printf '%s' "$p1" | docker run --rm -i --network none --entrypoint /nodejs/bin/node "$IMAGE" \
  --input-type=module -e 'import { hashPassword } from "/app/server/auth.js"; let s = ""; for await (const c of process.stdin) s += c; console.log(await hashPassword(s));')
unset p1 p2
# rewrite the env file in place, keeping its mode (600)
{ grep -v '^APP_PASSWORD_HASH=' "$ENV_FILE" || true; printf "APP_PASSWORD_HASH='%s'\n" "$hash"; } > "$ENV_FILE.new"
chmod 600 "$ENV_FILE.new"
mv "$ENV_FILE.new" "$ENV_FILE"
echo "APP_PASSWORD_HASH written to $ENV_FILE (restart the container to use it)."
