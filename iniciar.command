#!/bin/bash
# Clique duas vezes neste arquivo para ligar o servidor.
cd "$(dirname "$0")/server" || exit 1

if [ ! -d node_modules ]; then
  echo "Primeira execução — instalando dependências (leva alguns minutos)..."
  npm install || { echo "Falhou. Node.js está instalado?"; read -r; exit 1; }
  npx playwright install chromium || { echo "Falhou ao baixar o Chromium."; read -r; exit 1; }
fi

echo ""
echo "Servidor ligado. Deixe esta janela aberta enquanto usar o plugin."
echo "Para desligar: feche a janela ou aperte Control+C."
echo ""
npm start
