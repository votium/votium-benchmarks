#!/bin/sh
# Ejecuta un benchmark y deja el contenedor vivo HOLD_SECONDS para copiar los reportes
# con kubectl cp (un pod terminado ya no permite kubectl cp).
#   BENCHMARK=smoke     -> npm run benchmark:smoke  (reports/smoke.html)
#   BENCHMARK=castvote  -> npm run benchmark        (reports/castvote.html)
set -u

case "${BENCHMARK:-smoke}" in
  smoke)    script="benchmark:smoke"; report="reports/smoke.html" ;;
  castvote) script="benchmark";       report="reports/castvote.html" ;;
  *) echo "BENCHMARK desconocido: ${BENCHMARK} (usa smoke o castvote)" >&2; exit 2 ;;
esac

echo "== votium-caliper: BENCHMARK=${BENCHMARK} ($(date -u +%FT%TZ)) =="
npm run "$script"
status=$?

if [ "$status" -eq 0 ]; then
  echo "== OK. Reporte: /work/${report}"
else
  echo "== FALLÓ con código ${status}. Revisa el log de arriba." >&2
fi
[ -f crypto/election/run.json ] && echo "== Elección usada: $(grep -o '"electionId": *"[^"]*"' crypto/election/run.json)"

hold="${HOLD_SECONDS:-0}"
if [ "$hold" -gt 0 ]; then
  echo "== Esperando ${hold}s para copiar reportes:"
  echo "   kubectl cp backend/\$(hostname):/work/reports ./reports"
  sleep "$hold"
fi
exit "$status"
