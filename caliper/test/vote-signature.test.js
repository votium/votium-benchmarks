'use strict';
/**
 * Pruebas offline de la firma de votos (node --test). No necesitan la red.
 *
 * `chaincodeVerify` replica literalmente U.verifyTokenSignature de
 * votium-chaincode/common/util.js: si el chaincode cambia sus parámetros, actualizar aquí.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { tokenMessage, newNullifier, signToken, verifyToken } = require('../workloads/lib/vote-signature');

function chaincodeVerify(publicKeyPem, message, signatureB64) {
  try {
    const sig = Buffer.from(String(signatureB64), 'base64');
    if (!sig.length) return false;
    return crypto.verify(
      'sha384',
      Buffer.from(message, 'utf8'),
      { key: crypto.createPublicKey(publicKeyPem), padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 },
      sig,
    );
  } catch {
    return false;
  }
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
const electionId = 'bench-20261203120000';

test('el mensaje tiene el formato del chaincode', () => {
  assert.strictEqual(tokenMessage('e1', 'ab'), 'votium|v1|e1|ab');
});

test('el nullifier es hex minúscula de 64 caracteres (assertHex64)', () => {
  for (let i = 0; i < 100; i++) assert.match(newNullifier(), /^[0-9a-f]{64}$/);
});

test('la firma del workload la acepta la verificación del chaincode', () => {
  const n = newNullifier();
  const sig = signToken(privateKey, electionId, n);
  assert.ok(chaincodeVerify(publicPem, tokenMessage(electionId, n), sig));
  assert.ok(verifyToken(publicKey, electionId, n, sig));
});

test('la firma no sirve para otro nullifier ni otra elección', () => {
  const n = newNullifier();
  const sig = signToken(privateKey, electionId, n);
  assert.strictEqual(chaincodeVerify(publicPem, tokenMessage(electionId, newNullifier()), sig), false);
  assert.strictEqual(chaincodeVerify(publicPem, tokenMessage('otra-eleccion', n), sig), false);
});

test('una clave distinta a la de la elección es rechazada', () => {
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const n = newNullifier();
  assert.strictEqual(chaincodeVerify(publicPem, tokenMessage(electionId, n), signToken(other, electionId, n)), false);
});
