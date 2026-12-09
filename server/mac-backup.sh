#!/bin/bash
# CheckerAuto: weekly copy of the home server's archive to this Mac (~/CheckerAuto-backup/archive.db, previous copy kept as archive-prev.db).
# Install (once):   curl -fsSL https://raw.githubusercontent.com/OxBong/Okazje/main/server/mac-backup.sh | bash -s install
# Run now:          bash ~/CheckerAuto-backup/backup.sh
set -u
DIR="$HOME/CheckerAuto-backup"
if [ "${1:-}" = install ]; then
  mkdir -p "$DIR"
  curl -fsSL https://raw.githubusercontent.com/OxBong/Okazje/main/server/mac-backup.sh -o "$DIR/backup.sh" && chmod +x "$DIR/backup.sh"
  P="$HOME/Library/LaunchAgents/com.checkerauto.backup.plist"
  mkdir -p "$(dirname "$P")"
  cat > "$P" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.checkerauto.backup</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$DIR/backup.sh</string></array>
  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>12</integer></dict>
  <key>StandardOutPath</key><string>$DIR/backup.log</string><key>StandardErrorPath</key><string>$DIR/backup.log</string>
</dict></plist>
PL
  launchctl unload "$P" 2>/dev/null; launchctl load "$P"
  echo "Installed: every Sunday 12:00 (or the next time the Mac is awake). Running the first copy now..."
  exec bash "$DIR/backup.sh"
fi
cd "$DIR" || exit 1
echo "$(date '+%F %T') backup start"
for host in 192.168.1.70 gaming; do
  if scp -q -o BatchMode=yes -o ConnectTimeout=20 "oxbing@$host:.okazje/archive-backup.db" archive.db.part; then
    [ -f archive.db ] && mv -f archive.db archive-prev.db
    mv -f archive.db.part archive.db
    echo "$(date '+%F %T') ok from $host: $(du -h archive.db | cut -f1)"; exit 0
  fi
done
rm -f archive.db.part; echo "$(date '+%F %T') FAILED (server not reachable, or no backup copy yet)"; exit 1
