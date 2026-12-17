#!/bin/bash
# Publica en public_html la última versión del repositorio GitHub Aperorestobar/apero-web.
# Lo ejecuta cPanel cada 5 minutos (Cron Jobs). Descarga directa del paquete (sin la API de GitHub, que tiene límite de consultas).
set -e
REPO="Aperorestobar/apero-web"
WEB="$HOME/public_html"
STATE="$HOME/.apero-web-version"
TMP="$HOME/.apero-web-tmp"
LOG="$HOME/.apero-web-deploy.log"
ST="$WEB/estado-publicacion.txt"
paso(){ echo "$(date '+%F %T') $*" >> "$ST.tmp"; }
rm -f "$ST.tmp"; paso "inicio"
trap 'paso "fin (codigo $?)"; tail -n 20 "$ST.tmp" > "$ST" 2>/dev/null; rm -f "$ST.tmp"' EXIT

# Deja instalado ~/apero-deploy.sh: el comando local que llama Cron Jobs (sin "curl | bash" en la línea del cron)
if [ ! -f "$HOME/apero-deploy.sh" ]; then
  cat > "$HOME/apero-deploy.sh" <<'WRAP'
#!/bin/bash
# Apero web: descarga el publicador más reciente y lo ejecuta. Lo llama Cron Jobs cada 5 minutos.
T=$(mktemp) || exit 0
if curl -fsSL -m 60 "https://raw.githubusercontent.com/Aperorestobar/apero-web/main/deploy.sh" -o "$T"; then /bin/bash "$T"; fi
rm -f "$T"
WRAP
  chmod 755 "$HOME/apero-deploy.sh"
  paso "instalado ~/apero-deploy.sh"
fi

# Primera publicación: el WordPress antiguo (sin uso) se MUEVE completo a ~/respaldo-wordpress-FECHA.
if [ -f "$WEB/wp-config.php" ] && [ ! -f "$WEB/.apero-web-ok" ]; then
  BK="$HOME/respaldo-wordpress-$(date +%Y%m%d-%H%M)"
  mkdir -p "$BK"
  shopt -s dotglob nullglob
  for f in "$WEB"/*; do
    case "$(basename "$f")" in (.well-known|cgi-bin) ;; (*) mv "$f" "$BK"/ ;; esac
  done
  shopt -u dotglob nullglob
  rm -f "$STATE"
fi

# Versión exacta más nueva (protocolo git por HTTP: sin la API de GitHub y sin copias en caché)
SHA=$(curl -fsSL -m 30 "https://github.com/$REPO.git/info/refs?service=git-upload-pack" 2>/dev/null | grep -a -o '[0-9a-f]\{40\} refs/heads/main' | head -1 | cut -d' ' -f1)
if [ -z "$SHA" ] && command -v git >/dev/null 2>&1; then SHA=$(git ls-remote "https://github.com/$REPO.git" refs/heads/main 2>/dev/null | cut -f1); fi
paso "sha=${SHA:-vacio} curl=$(command -v curl) git=$(command -v git)"
if [ -z "$SHA" ]; then echo "$(date '+%F %T') no se pudo leer la versión" >> "$LOG"; exit 0; fi
if [ -f "$STATE" ] && [ "$(cat "$STATE")" = "$SHA" ] && [ -f "$WEB/index.html" ]; then paso "sin cambios"; exit 0; fi
paso "estado anterior=$(cat "$STATE" 2>/dev/null)"

rm -rf "$TMP"; mkdir -p "$TMP"
if ! curl -fsSL --retry 2 -m 60 "https://codeload.github.com/$REPO/tar.gz/$SHA" -o "$TMP/web.tgz"; then
  echo "$(date '+%F %T') descarga fallida $SHA" >> "$LOG"; rm -rf "$TMP"; exit 0
fi
SUM="$SHA"

mkdir -p "$TMP/x"
tar -xzf "$TMP/web.tgz" -C "$TMP/x" --strip-components=1
cd "$TMP/x"
[ -f index.html ] || { echo "$(date '+%F %T') paquete sin index.html" >> "$LOG"; exit 1; }
mkdir -p "$WEB/img"
cp -f index.html reserva.html favicon.png apple-touch-icon.png build.txt "$WEB"/
cp -f img/* "$WEB/img/"
# Libro de reservas del personal (elapero.cl/libro/) y el motor que usa
if [ -d libro ]; then mkdir -p "$WEB/libro"; cp -f libro/* "$WEB/libro/"; fi
[ -f reservas-api.js ] && cp -f reservas-api.js "$WEB"/
# .htaccess: se reemplaza solo si es el nuestro (o no existe)
if [ ! -f "$WEB/.htaccess" ] || grep -q "Options -Indexes" "$WEB/.htaccess"; then cp -f .htaccess "$WEB/"; fi
# El menú del día viene solo desde el script de Google; se eliminan archivos antiguos que exponían la semana.
rm -f "$WEB/lunch.json"
rm -rf "$WEB/admin"
echo "$SUM" > "$STATE"
paso "publicado $(cat build.txt 2>/dev/null)"
touch "$WEB/.apero-web-ok"
echo "$(date '+%F %T') publicado $(cat build.txt 2>/dev/null)" >> "$LOG"
cd "$HOME" && rm -rf "$TMP"
