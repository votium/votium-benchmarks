'use strict';
/**
 * Lectura de crypto/election/run.json, el archivo que escribe scripts/setup-election.js con la
 * elección de prueba activa. Lo comparten todos los workers de Caliper, así que todos votan en
 * la misma elección sin coordinarse entre ellos.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const RUN_FILE = path.join(ROOT, 'crypto', 'election', 'run.json');

function loadRun() {
  let run;
  try {
    run = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8'));
  } catch (e) {
    throw new Error(`No se pudo leer ${RUN_FILE}. Ejecuta antes "npm run setup". (${e.message})`);
  }
  for (const k of ['electionId', 'channel', 'candidates', 'privateKeyPath', 'endDate']) {
    if (!run[k] || (Array.isArray(run[k]) && !run[k].length)) throw new Error(`run.json: falta "${k}"`);
  }
  if (Date.now() > Date.parse(run.endDate)) {
    throw new Error(`La elección ${run.electionId} terminó el ${run.endDate}. Ejecuta "npm run setup" otra vez.`);
  }
  return run;
}

function loadPrivateKey(run) {
  return require('crypto').createPrivateKey(fs.readFileSync(path.resolve(ROOT, run.privateKeyPath)));
}

module.exports = { ROOT, RUN_FILE, loadRun, loadPrivateKey };
