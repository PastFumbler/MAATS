#!/bin/bash
# MAATS: install the maps server's kit on the shared server, as root (docs/SERVER.md, "The install kit").
#
#     bash install.sh --deploy-key-file <file holding the MAATS public key line>
#
# deploy.ps1 (on the owner's PC) sends this folder and runs it as root with the MAATS key. Run it again after
# any change to this folder: it is safe to run many times and never overwrites the settings or the maps.
#
# What it makes, and nothing else:
#   - the users maats (runs the program; no login, not in the docker group) and maats-deploy (key login
#     only, with the "restrict" option: no forwarding of any kind, no terminal);
#   - /opt/maats and its folders, with their owners;
#   - the apt package python3.12-venv, if missing;
#   - /usr/local/sbin/maats-release, maats-team-busy and maats-caddy-change, the web address template and the
#     bundle check that maats-release runs (/usr/local/share/maats/);
#   - the units maats.slice, maats-server.service and maats-packs@.service;
#   - /etc/sudoers.d/maats, once visudo has checked it.
# It never touches the team's folder, units, users, web front settings, firewall, Docker, SSH or fail2ban
# files, apt settings, /etc/hosts or the team's own tools, and never edits root's login keys (the owner adds
# MAATS's line there; this only reads it, to warn if "restrict" is missing).
#
# For the tests only: --prefix <folder> writes every file under that folder and prints the system commands
# (users, apt, systemctl, chown, visudo) instead of running them.
set -euo pipefail
umask 022
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C.UTF-8

KIT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
P=""
KEY_FILE=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --deploy-key-file) KEY_FILE=${2-}; shift 2 ;;
    --prefix) P=${2-}; shift 2 ;;
    *) echo "FAILED: unknown option $1" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
fail() { say "FAILED: $*"; exit 1; }
# A system command: run it, or with --prefix only say it.
sys() {
  if [[ -n $P ]]; then
    say "WOULD RUN: $*"
  else
    "$@"
  fi
}

if [[ -n $P ]]; then
  [[ $P == /* && -d $P ]] || fail "--prefix needs an existing folder given by its full path"
  say "Test run under $P: system commands are only shown."
else
  [[ $(id -u) -eq 0 ]] || fail "run this as root"
  if [[ -r /etc/os-release ]] && ! grep -qx 'VERSION_ID="24.04"' /etc/os-release; then
    say "Note: this kit was made for Ubuntu 24.04."
  fi
fi

for file in maats.slice maats-server.service maats-packs@.service maats.sudoers maats-release maats-team-busy \
    caddy_change.py check_bundle.py maats.caddy.template server.toml; do
  [[ -f $KIT/$file ]] || fail "the kit has no $file"
done
[[ -n $KEY_FILE && -f $KEY_FILE ]] || fail "give --deploy-key-file with the MAATS public key line"
key_line=$(tr -d '\r' <"$KEY_FILE" | head -n 1)
if ! [[ $key_line =~ ^(ssh-ed25519|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ssh-rsa)\ [A-Za-z0-9+/]+={0,2}(\ [A-Za-z0-9@._-]{1,64})?$ ]]; then
  fail "the key file must hold one public key line (type, key, an optional plain comment) and no options"
fi
key_blob=$(cut -d' ' -f2 <<<"$key_line")

# --- Root's login keys: read only ------------------------------------------------------------------------
root_keys=$P/root/.ssh/authorized_keys
if [[ -r $root_keys ]] && grep -qF -- "$key_blob" "$root_keys"; then
  say "Note: the deploy key also logs in as root. A separate MAATS root key (\"root_key\" in the private settings)"
  say "      is safer: a stolen deploy key then cannot reach root (docs/SERVER.md, \"The install kit\")."
  if ! grep -F -- "$key_blob" "$root_keys" | grep -qE '^restrict( |,)'; then
    say "WARNING: root's MAATS key line has no \"restrict\" option in front; ask the owner to add it."
  fi
else
  say "The deploy key is not in root's login keys: good (MAATS's root key is a separate one)."
fi

# --- Users ---------------------------------------------------------------------------------------------
if [[ -z $P ]] && id maats >/dev/null 2>&1; then
  say "The user maats is there."
else
  sys useradd --system --user-group --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin maats
fi
if [[ -z $P ]] && id maats-deploy >/dev/null 2>&1; then
  say "The user maats-deploy is there."
else
  sys useradd --system --user-group --home-dir /home/maats-deploy --no-create-home --shell /bin/bash maats-deploy
  # No password can ever work ("*"), and the account is not "locked" ("!"), which would stop key logins too.
  sys usermod -p '*' maats-deploy
fi
if [[ -z $P ]]; then
  for user in maats maats-deploy; do
    if id -nG "$user" | tr ' ' '\n' | grep -qxE 'root|docker|sudo|admin|wheel|adm|systemd-journal|lxd|disk|shadow'; then
      fail "the user $user is in a group it must never be in ($(id -nG "$user")); nothing more was changed"
    fi
  done
fi

# --- Folders -------------------------------------------------------------------------------------------
# Root never follows a link here: a folder the user maats owns could hold a link that maats put there, and
# chown or chmod through it would hand maats a folder of root's. A link is refused; chown never follows one.
# Only folders whose parent is root's are made here (maps/incoming is made by the map job itself, as maats).
folder() {   # folder <path> <owner> <group> <mode>
  [[ -L $P$1 ]] && fail "$1 is a link, not a folder; refused (nothing more was changed)"
  mkdir -p -- "$P$1"
  [[ -L $P$1 || ! -d $P$1 ]] && fail "$1 is not a plain folder; refused (nothing more was changed)"
  sys chown -h "$2:$3" "$P$1"
  chmod "$4" -- "$P$1"
}
folder /opt/maats root root 0755
folder /opt/maats/releases root maats 0750
folder /opt/maats/maps maats maats 0750
folder /opt/maats/data maats maats 0700
folder /opt/maats/state maats maats 0750
folder /opt/maats/incoming maats-deploy maats 2750
folder /home/maats-deploy root root 0755
folder /home/maats-deploy/.ssh root root 0755
folder /usr/local/share/maats root root 0755

if [[ ! -e $P/opt/maats/server.toml ]]; then
  install -m 0640 -- "$KIT/server.toml" "$P/opt/maats/server.toml"
  sys chown root:maats "$P/opt/maats/server.toml"
  say "Wrote the starting settings /opt/maats/server.toml."
else
  say "Kept the settings /opt/maats/server.toml as they are."
fi

# The deploy user's one login key, owned by root so that user cannot change it.
printf 'restrict %s\n' "$key_line" >"$P/home/maats-deploy/.ssh/.authorized_keys.new"
chmod 0644 -- "$P/home/maats-deploy/.ssh/.authorized_keys.new"
mv -f -- "$P/home/maats-deploy/.ssh/.authorized_keys.new" "$P/home/maats-deploy/.ssh/authorized_keys"
sys chown root:root "$P/home/maats-deploy/.ssh/authorized_keys"

# --- Python ----------------------------------------------------------------------------------------------
if [[ -z $P ]] && dpkg-query -W -f='${Status}' python3.12-venv 2>/dev/null | grep -q 'install ok installed'; then
  say "The apt package python3.12-venv is there."
else
  sys apt-get install -y --no-install-recommends -o DPkg::Lock::Timeout=600 python3.12-venv
fi

# --- Root's helpers (from this kit, never from a release) ----------------------------------------------------
mkdir -p -- "$P/usr/local/sbin"
install -m 0755 -- "$KIT/maats-release" "$P/usr/local/sbin/maats-release"
install -m 0755 -- "$KIT/maats-team-busy" "$P/usr/local/sbin/maats-team-busy"
install -m 0755 -- "$KIT/caddy_change.py" "$P/usr/local/sbin/maats-caddy-change"
install -m 0644 -- "$KIT/maats.caddy.template" "$P/usr/local/share/maats/maats.caddy.template"
# maats-release checks every bundle with this copy (root's, from the kit), never with the bundle's own.
install -m 0644 -- "$KIT/check_bundle.py" "$P/usr/local/share/maats/check_bundle.py"
sys chown root:root "$P/usr/local/sbin/maats-release" "$P/usr/local/sbin/maats-team-busy" \
  "$P/usr/local/sbin/maats-caddy-change" "$P/usr/local/share/maats/maats.caddy.template" \
  "$P/usr/local/share/maats/check_bundle.py"

# --- Units ---------------------------------------------------------------------------------------------
mkdir -p -- "$P/etc/systemd/system"
for unit in maats.slice maats-server.service maats-packs@.service; do
  install -m 0644 -- "$KIT/$unit" "$P/etc/systemd/system/$unit"
done
sys systemctl daemon-reload
sys systemctl enable maats-server.service
if [[ -L $P/opt/maats/current ]]; then
  sys systemctl restart maats-server.service
else
  say "No release yet: the maps server starts with the first one shipped."
fi

# --- sudo ----------------------------------------------------------------------------------------------
mkdir -p -- "$P/etc/sudoers.d"
sys visudo -cf "$KIT/maats.sudoers"
install -m 0440 -- "$KIT/maats.sudoers" "$P/etc/sudoers.d/.maats.new"
sys chown root:root "$P/etc/sudoers.d/.maats.new"
mv -f -- "$P/etc/sudoers.d/.maats.new" "$P/etc/sudoers.d/maats"
# The whole of sudo's settings, with the MAATS file in place: if they do not pass, the file goes at once.
if [[ -z $P ]]; then
  visudo -c >/dev/null || { rm -f -- /etc/sudoers.d/maats; fail "sudo's settings did not pass visudo with the MAATS file; it was removed"; }
else
  say "WOULD RUN: visudo -c"
fi

say "SUCCESS: the MAATS kit is installed. Next: ship a release (deploy.ps1 ship)."
