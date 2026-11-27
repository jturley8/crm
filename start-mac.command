#!/bin/bash
# Double-click this file (or run ./start-mac.command) to start the CRM on your Mac.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed."
  if command -v brew >/dev/null 2>&1; then
    echo "Installing it with Homebrew..."; brew install node || exit 1
  else
    echo "Install Node 22 from https://nodejs.org (or install Homebrew from https://brew.sh), then run this again."
    exit 1
  fi
fi

if [ ! -d node_modules ]; then
  echo "First run: installing dependencies (about a minute)..."
  npm install || { echo "npm install failed. If it mentions compilers, run: xcode-select --install"; exit 1; }
fi

# Password for the owner account. Saved in .crm-env so you only set it once.
if [ -f .crm-env ]; then . ./.crm-env; fi
if [ -z "$CRM_PASSWORD" ]; then
  read -r -s -p "Choose a password for your CRM: " CRM_PASSWORD; echo
  echo "export CRM_PASSWORD='$CRM_PASSWORD'" > .crm-env; chmod 600 .crm-env
fi
export CRM_PASSWORD
export PORT="${PORT:-3000}"
export DATA_DIR="${DATA_DIR:-$PWD/data}"

echo "Starting CRM at http://localhost:$PORT  (Ctrl+C to stop). Data is in $DATA_DIR"
( sleep 2; open "http://localhost:$PORT" ) &
exec node server.js
