#!/usr/bin/env bash
# shellcheck disable=SC2015  # o ramo do meio é um echo, que não falha
# Teste do homologar.sh sem servidor: um `ssh` falso no PATH registra o que
# seria executado. Uso: bash hiperbold/scripts/homologar.test.sh
set -uo pipefail
AQUI="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/ssh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$SSH_LOG"
cat > /dev/null
exit 0
EOF
chmod +x "$TMP/bin/ssh"
export SSH_LOG="$TMP/ssh.log"

falhas=0
confere() { # descrição, código esperado, args...
  local desc="$1" esperado="$2"; shift 2
  : > "$SSH_LOG"
  PATH="$TMP/bin:$PATH" bash "$AQUI/homologar.sh" "$@" > "$TMP/out" 2>&1
  local obtido=$?
  if [ "$obtido" = "$esperado" ]; then echo "ok   $desc"; else echo "FAIL $desc (saiu $obtido, esperado $esperado)"; cat "$TMP/out"; falhas=$((falhas+1)); fi
}

bash -n "$AQUI/homologar.sh" && bash -n "$AQUI/homologar-remoto.sh" && echo "ok   sintaxe" || { echo "FAIL sintaxe"; falhas=$((falhas+1)); }

confere "sem branch recusa" 2
confere "opção desconhecida recusa" 2 main --apagar-tudo
confere "duas branches recusa" 2 main outra
confere "branch com ; recusa" 2 'main;rm -rf ~'
confere "branch com espaço recusa" 2 'main x'
confere "branch com .. recusa" 2 'a..b'
confere "branch começando com - recusa" 2 -- '-x'
HOMOLOG_PORTA_WEB='3490;id' confere "porta de teste inválida recusa" 2 main
[ ! -s "$SSH_LOG" ] && echo "ok   nada recusado chegou ao ssh" || { echo "FAIL ssh chamado em caso recusado"; falhas=$((falhas+1)); }

confere "branch válida com barra passa" 0 feat/homologar --zerar --script-local
grep -q 'bash -s -- feat/homologar' "$SSH_LOG" && echo "ok   checkout recebe a branch" || { echo "FAIL checkout sem a branch"; falhas=$((falhas+1)); }
grep -q '\.homologar-remoto\.sh --zerar' "$SSH_LOG" && echo "ok   --zerar chega à parte remota" || { echo "FAIL --zerar não repassado"; cat "$SSH_LOG"; falhas=$((falhas+1)); }

HOMOLOG_PORTA_WEB=3490 confere "porta de teste válida passa" 0 main --script-local
grep -q 'HOMOLOG_PORTA_WEB=3490 bash' "$SSH_LOG" && echo "ok   porta de teste repassada" || { echo "FAIL porta não repassada"; falhas=$((falhas+1)); }

# Compose e app.env gerados: renderiza o heredoc do compose do homologar-remoto.sh.
REMOTO="$AQUI/homologar-remoto.sh"
{
  echo 'PROJETO=p; REDE=r; RUNTIME=/rt; PORTA_WEB=3490; ORIGEM=http://x'
  sed -n '/^cat > "\$RUNTIME\/compose.yml" <<EOF/,/^EOF$/p' "$REMOTO" | sed 's#^cat > "$RUNTIME/compose.yml"#cat#'
} > "$TMP/render-compose.sh"
bash "$TMP/render-compose.sh" > "$TMP/compose.out" 2>&1
grep -q '^  waha:' "$TMP/compose.out" && grep -q 'devlikeapro/waha:latest-2026.10.1' "$TMP/compose.out" \
  && grep -q 'waha-data:/app/.sessions' "$TMP/compose.out" && grep -q 'waha-media:/app/.media' "$TMP/compose.out" \
  && grep -qE '^volumes:' "$TMP/compose.out" && grep -qE '^  waha-data:$' "$TMP/compose.out" && grep -qE '^  waha-media:$' "$TMP/compose.out" \
  && grep -q 'sha512:${WAHA_API_KEY_SHA512}' "$TMP/compose.out" \
  && echo "ok   compose gerado tem waha e os dois volumes" || { echo "FAIL compose sem waha/volumes"; falhas=$((falhas+1)); }
if python3 -c 'import yaml' 2>/dev/null; then
  python3 -c 'import sys,yaml; d=yaml.safe_load(open(sys.argv[1])); assert "waha" in d["services"] and set(d["volumes"])=={"waha-data","waha-media"}' "$TMP/compose.out" \
    && echo "ok   compose gerado é YAML válido" || { echo "FAIL compose YAML"; falhas=$((falhas+1)); }
fi
grep -q '^WAHA_GLOBAL_WEBHOOK_ENABLED=true$' "$REMOTO" && grep -q '^WAHA_API_BASE_URL=http://waha:3000$' "$REMOTO" \
  && echo "ok   app.env tem WAHA_GLOBAL_WEBHOOK_ENABLED=true e aponta para waha" || { echo "FAIL app.env WAHA"; falhas=$((falhas+1)); }

echo "falhas: $falhas"
[ "$falhas" = 0 ]
