#!/bin/sh
# Backup diário do banco da versão de casa (docs/casa.md).
# Roda pelo LaunchAgent local.quadro.backup ou à mão:
#   sh ~/.quadro/app/deploy/casa/backup.sh
#
# - Usa a API de backup online do SQLite: é segura com o servidor rodando e com o WAL
#   (copiar só o .sqlite perderia o que ainda está no -wal).
# - Confere a cópia com integrity_check antes de guardá-la.
# - Apaga as cópias diárias com mais de 30 dias. Cópias com outro nome (ex.: uma cópia
#   manual antes de uma atualização) nunca são apagadas.
# - Nunca imprime o conteúdo do banco.
set -eu
umask 077

QUADRO_DIR="${QUADRO_DIR:-$HOME/.quadro}"
DB="$QUADRO_DIR/data/quadro.sqlite"
DEST_DIR="$QUADRO_DIR/backups"
KEEP_DAYS=30

if [ ! -f "$DB" ]; then
  echo "backup: banco não encontrado em $DB" >&2
  exit 1
fi
mkdir -p "$DEST_DIR"

STAMP=$(date +%Y-%m-%d)
DEST="$DEST_DIR/quadro-$STAMP.sqlite"
PARTIAL="$DEST.parcial"
rm -f "$PARTIAL"

/usr/bin/sqlite3 "$DB" ".backup '$PARTIAL'"
CHECK=$(/usr/bin/sqlite3 "$PARTIAL" "PRAGMA integrity_check;" 2>/dev/null) || CHECK="erro"
if [ "$CHECK" != "ok" ]; then
  rm -f "$PARTIAL"
  echo "backup: a cópia de $STAMP falhou no integrity_check; nada foi guardado" >&2
  exit 1
fi
mv -f "$PARTIAL" "$DEST"

find "$DEST_DIR" -type f -name 'quadro-20[0-9][0-9]-[0-9][0-9]-[0-9][0-9].sqlite' -mtime +"$KEEP_DAYS" -delete
echo "backup: ok ($STAMP)"
