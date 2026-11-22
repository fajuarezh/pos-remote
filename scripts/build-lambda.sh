#!/usr/bin/env bash
set -e

echo "=== Empaquetando pos-remote-backend para AWS Lambda ==="
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

mkdir -p dist
rm -f dist/pos-remote-lambda.zip

echo "Generando paquete ZIP..."
zip -q -r dist/pos-remote-lambda.zip src package.json -x "*/.git/*"

# Incluir node_modules en el zip
zip -q -r -u dist/pos-remote-lambda.zip node_modules -x "*.git*" "*.md" "*.txt"

echo "Paquete generado exitosamente en: $DIR/dist/pos-remote-lambda.zip"
ls -lh dist/pos-remote-lambda.zip

