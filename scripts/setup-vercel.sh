#!/bin/bash
# Setup de Vercel para COOPASAPORTES
# Uso: cd CoopPasaportes && bash scripts/setup-vercel.sh
# Requisito: estar logueado en Vercel (vercel login)
set -e

echo "=== Verificando login de Vercel ==="
vercel whoami || { echo "ERROR: ejecute 'vercel login' primero"; exit 1; }

echo ""
echo "=== Vinculando proyecto ==="
cd "$(dirname "$0")/.."
vercel link --yes 2>&1 || true

echo ""
echo "=== Configurando variables de entorno ==="

# Leer valores de .env.neon y .env.vercel
source_env() {
  local file="$1"
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^#.*$ || -z "$key" ]] && continue
    value="${value%\"}"
    value="${value#\"}"
    eval "export $key=\"$value\""
  done < "$file"
}

source_env .env.neon
source_env .env.vercel

# Variables obligatorias
vercel env add DATA_STORE production <<< "postgres" 2>/dev/null || true
vercel env add DATABASE_URL_APP production <<< "$DATABASE_URL_APP" 2>/dev/null || true
vercel env add PII_KEY production <<< "$PII_KEY" 2>/dev/null || true
vercel env add PII_INDEX_KEY production <<< "$PII_INDEX_KEY" 2>/dev/null || true
vercel env add SESSION_SECRET production <<< "$SESSION_SECRET" 2>/dev/null || true
vercel env add CRON_SECRET production <<< "$CRON_SECRET" 2>/dev/null || true

echo ""
echo "=== Variables configuradas ==="
echo "Faltan por configurar manualmente después del primer deploy:"
echo "  - APP_URL (el dominio que Vercel asigne)"
echo "  - CORS_ORIGINS (mismo dominio)"
echo "  - HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN (cuando se tengan)"
echo "  - Sin Hostinger: agregar NODE_ENV=development"
echo ""
echo "Para desplegar: vercel --prod"
