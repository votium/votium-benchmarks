#!/usr/bin/env node
'use strict';
/**
 * Genera networks/votium-network.yaml (configuración de red de Caliper v2) a partir de las
 * credenciales de Org1 que publica votium-fabric-network (scripts/backend/export.sh):
 *
 *   <FABRIC_CREDENTIALS_DIR>/api-identity.json  { mspId, certificate, privateKey }
 *   <FABRIC_CREDENTIALS_DIR>/client-tls.json    { cert, key, peerTlsCa }
 *   <FABRIC_CREDENTIALS_DIR>/connection.json    { endpoint, channel, mspId, chaincodes }
 *
 * En EKS son las claves del Secret `fabric-writer` (namespace backend), el mismo que usa
 * votium-api, montado en /etc/fabric/writer. En local: OUT_DIR=<dir> make backend-export.
 *
 * Los PEM se escriben en crypto/generated/ (permisos 600, fuera de git) y el YAML generado
 * solo contiene rutas, nunca claves.
 *
 * Variables:
 *   FABRIC_CREDENTIALS_DIR  directorio con los 3 JSON (por defecto /etc/fabric/writer)
 *   FABRIC_PEER_ENDPOINT    sobrescribe connection.endpoint (host:puerto)
 *   FABRIC_PEER_HOST_ALIAS  ssl-target-name-override, si el endpoint no coincide con el SAN del peer
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CRED_DIR = path.resolve(process.env.FABRIC_CREDENTIALS_DIR || '/etc/fabric/writer');
const GEN_DIR = path.join(ROOT, 'crypto', 'generated');
const OUT_FILE = path.join(ROOT, 'networks', 'votium-network.yaml');

// Chaincodes que usan los workloads: setup (elections, candidates) y medición (voting).
const CONTRACTS = ['elections', 'candidates', 'voting'];
const IDENTITY_NAME = 'org1-api';

function fail(msg) {
  console.error(`build-network: ${msg}`);
  process.exit(1);
}

function readJson(name) {
  const file = path.join(CRED_DIR, name);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    fail(`no se puede leer ${file} (¿FABRIC_CREDENTIALS_DIR correcto?)`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    fail(`${name} no es JSON válido`);
  }
}

// Validación manual: nunca se imprime el valor, para no filtrar claves en los logs.
function field(obj, key, file, pem = false) {
  const v = obj[key];
  if (typeof v !== 'string' || !v.length) fail(`${file}: falta el campo "${key}"`);
  if (pem && !v.includes('-----BEGIN ')) fail(`${file}: el campo "${key}" no es PEM`);
  return v;
}

function writeSecret(name, content) {
  const file = path.join(GEN_DIR, name);
  fs.writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, { mode: 0o600 });
  return file;
}

const q = (s) => JSON.stringify(String(s)); // escalar YAML seguro

function main() {
  const identity = readJson('api-identity.json');
  const tls = readJson('client-tls.json');
  const conn = readJson('connection.json');

  const mspId = field(identity, 'mspId', 'api-identity.json');
  if (field(conn, 'mspId', 'connection.json') !== mspId) {
    fail(`mspId distinto entre api-identity.json y connection.json`);
  }
  if (mspId !== 'Org1MSP') {
    fail(`se esperaba Org1MSP (única con permiso para voting.CastVote) y llegó ${mspId}`);
  }
  const channel = field(conn, 'channel', 'connection.json');
  const endpoint = process.env.FABRIC_PEER_ENDPOINT || field(conn, 'endpoint', 'connection.json');
  if (!/^[A-Za-z0-9.-]+:\d+$/.test(endpoint)) fail(`endpoint inválido: ${endpoint}`);

  const deployed = Array.isArray(conn.chaincodes) ? conn.chaincodes : [];
  const missing = CONTRACTS.filter((c) => !deployed.includes(c));
  if (missing.length) fail(`chaincodes no presentes en connection.json: ${missing.join(', ')}`);

  fs.mkdirSync(GEN_DIR, { recursive: true, mode: 0o700 });
  const files = {
    identityCert: writeSecret('identity-cert.pem', field(identity, 'certificate', 'api-identity.json', true)),
    identityKey: writeSecret('identity-key.pem', field(identity, 'privateKey', 'api-identity.json', true)),
    tlsCert: writeSecret('tls-cert.pem', field(tls, 'cert', 'client-tls.json', true)),
    tlsKey: writeSecret('tls-key.pem', field(tls, 'key', 'client-tls.json', true)),
    peerTlsCa: writeSecret('peer-tls-ca.pem', field(tls, 'peerTlsCa', 'client-tls.json', true)),
  };

  const alias = process.env.FABRIC_PEER_HOST_ALIAS;
  const grpcOptions = alias
    ? `\n        grpcOptions:\n          ssl-target-name-override: ${q(alias)}`
    : '';

  const yaml = `# GENERADO por scripts/build-network.js — no editar ni subir a git.
# Origen: ${CRED_DIR}
name: votium
version: "2.0.0"

caliper:
  blockchain: fabric
  sutOptions:
    # Los peers exigen TLS mutuo (CORE_PEER_TLS_CLIENTAUTHREQUIRED=true).
    # clientTls lo añade el parche patches/@hyperledger+caliper-fabric+0.6.0.patch.
    mutualTls: true
    clientTls:
      certPath: ${q(files.tlsCert)}
      keyPath: ${q(files.tlsKey)}

channels:
  - channelName: ${q(channel)}
    contracts:
${CONTRACTS.map((id) => `      - id: ${q(id)}`).join('\n')}

organizations:
  - mspid: ${q(mspId)}
    identities:
      certificates:
        - name: ${q(IDENTITY_NAME)}
          clientPrivateKey:
            path: ${q(files.identityKey)}
          clientSignedCert:
            path: ${q(files.identityCert)}
    peers:
      - endpoint: ${q(endpoint)}
        tlsCACerts:
          path: ${q(files.peerTlsCa)}${grpcOptions}
`;

  fs.writeFileSync(OUT_FILE, yaml);

  // Resumen SIN claves para scripts/setup-election.js (conexión directa con fabric-gateway).
  fs.writeFileSync(
    path.join(GEN_DIR, 'connection.json'),
    `${JSON.stringify({ endpoint, hostAlias: alias || null, channel, mspId, files }, null, 2)}\n`,
    { mode: 0o600 },
  );
  console.log(`build-network: ${path.relative(ROOT, OUT_FILE)} generado`);
  console.log(`  canal=${channel} msp=${mspId} peer=${endpoint}${alias ? ` alias=${alias}` : ''}`);
  console.log(`  contratos=${CONTRACTS.join(',')} identidad=${IDENTITY_NAME}`);
}

main();
