#!/usr/bin/env node
'use strict';
/**
 * Prepara en el ledger una elección de prueba ACTIVA para el benchmark. No forma parte de la
 * medición: se ejecuta antes de Caliper (npm run setup) y deja crypto/election/run.json, que
 * leen todos los workers.
 *
 *   1. Genera un par RSA-2048 propio de la elección (crypto/election/<id>/, permisos 600).
 *   2. elections.CreateElection(id, nombre, inicio, fin, clavePública)   [ADMINS: Org1|Org2]
 *   3. candidates.RegisterCandidate(id, cand, nombre) x N                [ADMINS, solo en CREATED]
 *   4. elections.StartElection(id)                                       [ADMINS, dentro de la ventana]
 *
 * Conecta con @hyperledger/fabric-gateway y TLS mutuo, igual que votium-api
 * (src/fabric/client/fabric-client.ts), usando lo que genera scripts/build-network.js.
 *
 * Variables:
 *   ELECTION_CANDIDATES      número de candidatos (por defecto 2)
 *   ELECTION_DURATION_HOURS  duración de la ventana (por defecto 6)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const grpc = require('@grpc/grpc-js');
const { connect, hash, signers } = require('@hyperledger/fabric-gateway');
const { ROOT, RUN_FILE } = require('../workloads/lib/run-config');
const { newNullifier, signToken, verifyToken } = require('../workloads/lib/vote-signature');

const GEN_DIR = path.join(ROOT, 'crypto', 'generated');
const ELECTION_DIR = path.join(ROOT, 'crypto', 'election');
const CANDIDATES = Number(process.env.ELECTION_CANDIDATES || 2);
const DURATION_HOURS = Number(process.env.ELECTION_DURATION_HOURS || 6);
const START_OFFSET_MS = 5 * 60 * 1000; // inicio 5 min en el pasado: tolera desfase de reloj con los peers

function fail(msg) {
  console.error(`setup-election: ${msg}`);
  process.exit(1);
}

function loadConnection() {
  const file = path.join(GEN_DIR, 'connection.json');
  if (!fs.existsSync(file)) fail(`falta ${file}. Ejecuta antes "npm run network".`);
  const conn = JSON.parse(fs.readFileSync(file, 'utf8'));
  const read = (p) => fs.readFileSync(p);
  return {
    ...conn,
    identityCert: read(conn.files.identityCert),
    identityKey: read(conn.files.identityKey),
    tlsCert: read(conn.files.tlsCert),
    tlsKey: read(conn.files.tlsKey),
    peerTlsCa: read(conn.files.peerTlsCa),
  };
}

function newElectionKeys(electionId) {
  const dir = path.join(ELECTION_DIR, electionId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privateKeyPath = path.join(dir, 'private.pem');
  fs.writeFileSync(privateKeyPath, privatePem, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'public.pem'), publicPem, { mode: 0o600 });

  // Autocomprobación: la firma que generará el workload debe verificar con esta clave pública.
  const n = newNullifier();
  if (!verifyToken(publicKey, electionId, n, signToken(privateKey, electionId, n))) {
    fail('la autocomprobación de firma RSA-PSS falló');
  }
  return { privateKeyPath, publicPem };
}

async function main() {
  const conn = loadConnection();

  const client = new grpc.Client(
    conn.endpoint,
    grpc.credentials.createSsl(conn.peerTlsCa, conn.tlsKey, conn.tlsCert), // TLS mutuo
    conn.hostAlias ? { 'grpc.ssl_target_name_override': conn.hostAlias } : {},
  );
  const gateway = connect({
    client,
    identity: { mspId: conn.mspId, credentials: conn.identityCert },
    signer: signers.newPrivateKeySigner(crypto.createPrivateKey(conn.identityKey)),
    hash: hash.sha256,
    endorseOptions: () => ({ deadline: Date.now() + 30000 }),
    submitOptions: () => ({ deadline: Date.now() + 30000 }),
    commitStatusOptions: () => ({ deadline: Date.now() + 60000 }),
  });

  try {
    const network = gateway.getNetwork(conn.channel);
    const elections = network.getContract('elections');
    const candidates = network.getContract('candidates');

    const now = Date.now();
    const electionId = `bench-${new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)}`;
    const startDate = new Date(now - START_OFFSET_MS).toISOString();
    const endDate = new Date(now + DURATION_HOURS * 3600 * 1000).toISOString();
    const { privateKeyPath, publicPem } = newElectionKeys(electionId);

    console.log(`setup-election: ${electionId} (${startDate} → ${endDate}) en ${conn.channel}`);

    await elections.submitTransaction('CreateElection', electionId, `Benchmark ${electionId}`, startDate, endDate, publicPem);
    console.log('  CreateElection ✔');

    const candidateIds = [];
    for (let i = 1; i <= CANDIDATES; i++) {
      const id = `cand-${i}`;
      await candidates.submitTransaction('RegisterCandidate', electionId, id, `Candidato ${i}`);
      candidateIds.push(id);
      console.log(`  RegisterCandidate ${id} ✔`);
    }

    await elections.submitTransaction('StartElection', electionId);
    console.log('  StartElection ✔');

    const election = JSON.parse(Buffer.from(await elections.evaluateTransaction('GetElection', electionId)).toString());
    if (election.status !== 'ACTIVE') fail(`estado inesperado tras StartElection: ${election.status}`);

    const run = {
      electionId,
      channel: conn.channel,
      candidates: candidateIds,
      startDate,
      endDate,
      privateKeyPath: path.relative(ROOT, privateKeyPath),
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(RUN_FILE, `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
    console.log(`setup-election: elección ACTIVE. ${path.relative(ROOT, RUN_FILE)} escrito`);
  } finally {
    gateway.close();
    client.close();
  }
}

main().catch((e) => {
  // Los errores del chaincode llegan como "CODIGO: mensaje" en e.details.
  const details = Array.isArray(e.details) ? e.details.map((d) => d.message).join(' | ') : '';
  fail(`${e.message}${details ? ` → ${details}` : ''}`);
});
