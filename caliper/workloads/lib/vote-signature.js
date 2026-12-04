'use strict';
/**
 * Firma de votos para Caliper.
 *
 * En producción el elector ciega el mensaje, el backend lo firma a ciegas y el elector quita el
 * cegado (RFC 9474, RSABSSA-SHA384-PSS-Deterministic). El resultado es una firma RSASSA-PSS
 * estándar, y el chaincode `voting` solo verifica esa firma final (votium-chaincode/common/util.js,
 * verifyTokenSignature). Por eso Caliper puede firmar directamente con la clave privada de la
 * elección de prueba: desde el punto de vista de la red la transacción es idéntica.
 *
 * Parámetros: SHA-384, MGF1-SHA-384, salt de 48 bytes. Deben coincidir con el chaincode.
 */
const crypto = require('crypto');

const SIGN_OPTIONS = Object.freeze({
  padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
  saltLength: 48,
});

/** Mensaje firmado. Formato fijo y versionado; idéntico a U.tokenMessage del chaincode. */
const tokenMessage = (electionId, nullifier) => `votium|v1|${electionId}|${nullifier}`;

/** 32 bytes aleatorios en hexadecimal minúscula (64 caracteres), como newNullifier() de votium-web. */
const newNullifier = () => crypto.randomBytes(32).toString('hex');

/** Firma en base64 del token (electionId, nullifier) con la clave privada de la elección. */
function signToken(privateKey, electionId, nullifier) {
  return crypto
    .sign('sha384', Buffer.from(tokenMessage(electionId, nullifier), 'utf8'), { key: privateKey, ...SIGN_OPTIONS })
    .toString('base64');
}

/** Verificación con los mismos parámetros que el chaincode (para pruebas). */
function verifyToken(publicKey, electionId, nullifier, signatureB64) {
  return crypto.verify(
    'sha384',
    Buffer.from(tokenMessage(electionId, nullifier), 'utf8'),
    { key: publicKey, ...SIGN_OPTIONS },
    Buffer.from(signatureB64, 'base64'),
  );
}

module.exports = { tokenMessage, newNullifier, signToken, verifyToken };
