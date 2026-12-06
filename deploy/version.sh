#!/usr/bin/env bash
# Versiones de la Bitácora: cada push a main es una versión nueva (vMAYOR.MENOR.PARCHE)
# y sus notas son los mensajes de los commits de ese push.
#
#   ./deploy/version.sh              # muestra cuál sería la siguiente versión y sus notas (no cambia nada)
#   ./deploy/version.sh --publicar   # crea la etiqueta anotada y la sube a origin
#
# Normalmente no se corre a mano: lo hace GitHub Actions en cada push
# (.github/workflows/version.yml). Sirve a mano si Actions está apagado.
#
# Qué número sube:
#   - [mayor] al final (o al inicio) del título de un commit   → 2.0.0   (cambio grande o que rompe algo)
#   - [menor] al final (o al inicio) del título                → 1.3.0
#   - [parche] al final (o al inicio) del título               → 1.2.1
#     Ej.: git commit -m "Nuevo módulo de inventario [mayor]"
#   - sin marca: si TODOS los commits empiezan con "Corrige", "Arregla" o "Fix" es
#     parche; si no, menor (casi todo push trae algo nuevo).
#
# Notas: el título del commit es el renglón principal y el cuerpo, el detalle. Lo
# que va después de un renglón con sólo "---" es técnico y no se muestra al admin.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

PUBLICAR="${1:-}"
REMOTO="${REMOTO:-origin}"

if git describe --tags --exact-match --match 'v[0-9]*' HEAD >/dev/null 2>&1; then
    echo "Esta versión ya tiene número: $(git describe --tags --exact-match --match 'v[0-9]*' HEAD)"
    exit 0
fi

ultima="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD 2>/dev/null || true)"
if [ -n "$ultima" ]; then
    rango="$ultima..HEAD"
elif [ -n "${DESDE:-}" ] && git cat-file -e "${DESDE}^{commit}" 2>/dev/null; then
    rango="$DESDE..HEAD"   # primera versión numerada: sólo lo de este push
else
    rango="HEAD~1..HEAD"
fi

calculo="$(python3 - "$rango" "${ultima:-v1.0.0}" "$([ -n "$ultima" ] && echo 1 || echo 0)" <<'PY'
import re, subprocess, sys

rango, ultima, hay_ultima = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
salida = subprocess.run(
    ["git", "log", "--no-merges", "--format=%s%x1f%b%x1e", rango],
    capture_output=True, text=True, check=True,
).stdout
commits = []
for registro in salida.split("\x1e"):
    if not registro.strip():
        continue
    titulo, _, cuerpo = registro.strip("\n").partition("\x1f")
    commits.append((titulo.strip(), cuerpo.strip("\n")))
if not commits:
    sys.exit(0)

# Una marca cuenta sólo al principio o al final del título ("Reportes nuevos [menor]"):
# mencionada a media frase o en el cuerpo es texto normal.
def marca(titulo):
    m = re.match(r"^\[(mayor|menor|parche)\]\s", titulo, re.I) or re.search(r"\s\[(mayor|menor|parche)\]$", titulo, re.I)
    return m.group(1).lower() if m else None
marcas = {marca(t) for t, _ in commits}
mayor, menor, parche = (int(n) for n in re.findall(r"\d+", ultima)[:3])
if not hay_ultima:
    nueva = (mayor, menor, parche)  # la primera es v1.0.0
elif "mayor" in marcas:
    nueva = (mayor + 1, 0, 0)
elif "menor" in marcas:
    nueva = (mayor, menor + 1, 0)
elif "parche" in marcas or all(re.match(r"(corrige|corregir|arregla|arreglar|fix)", t, re.I) for t, _ in commits):
    nueva = (mayor, menor, parche + 1)
else:
    nueva = (mayor, menor + 1, 0)

limpiar = lambda s: re.sub(r"^\[(mayor|menor|parche)\]\s+|\s+\[(mayor|menor|parche)\]$", "", s, flags=re.I).rstrip()
notas = []
for titulo, cuerpo in commits:  # git log: lo más reciente primero
    notas.append(f"- **{limpiar(titulo).strip()}**")
    for linea in cuerpo.splitlines():
        if linea.strip() == "---":
            break  # lo de abajo es técnico
        if linea.strip():
            notas.append("    " + limpiar(linea))
print("v%d.%d.%d" % nueva)
print("\n".join(notas))
PY
)"

if [ -z "$calculo" ]; then
    echo "No hay commits nuevos desde ${ultima:-el inicio}."
    exit 0
fi
nueva="$(head -n 1 <<<"$calculo")"
notas="$(tail -n +2 <<<"$calculo")"

echo "Versión anterior: ${ultima:-ninguna}"
echo "Versión nueva:    $nueva"
echo
echo "$notas"

[ "$PUBLICAR" = "--publicar" ] || exit 0

git tag -a "$nueva" -m "Bitácora $nueva" -m "$notas"
git push "$REMOTO" "$nueva"
echo
echo "Publicada $nueva."
# Para que se lea también en la página de Releases de GitHub (sólo si gh está disponible).
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    gh release create "$nueva" --title "Bitácora $nueva" --notes "$notas" --verify-tag >/dev/null && echo "Release creado en GitHub."
fi
