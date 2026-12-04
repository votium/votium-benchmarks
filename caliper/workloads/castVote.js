'use strict';
/**
 * Workload de escritura: voting.CastVote(electionId, candidateId, nullifier, signature).
 *
 * Cada transacción es un voto nuevo y válido:
 *   - nullifier aleatorio de 32 bytes (nunca se repite, evita NULLIFIER_USED)
 *   - firma RSA-PSS SHA-384 del token con la clave de la elección de prueba
 *   - candidato alterno entre los registrados en setup-election.js
 *
 * Por cada voto el chaincode: valida el MSP (Org1), lee la elección y el candidato con
 * llamadas a otros chaincodes, verifica la firma RSA y escribe en CouchDB. La política de
 * endorsement es OutOf(3, Org1..Org4).
 *
 * Argumentos de la ronda (benchmarks/*.yaml):
 *   invokerIdentity  identidad de la red de Caliper (por defecto org1-api)
 */
const { WorkloadModuleBase } = require('@hyperledger/caliper-core');
const { loadRun, loadPrivateKey } = require('./lib/run-config');
const { newNullifier, signToken } = require('./lib/vote-signature');

class CastVoteWorkload extends WorkloadModuleBase {
  async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
    await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
    this.run = loadRun();
    this.privateKey = loadPrivateKey(this.run);
    this.invokerIdentity = (roundArguments && roundArguments.invokerIdentity) || 'org1-api';
    this.txIndex = 0;
  }

  async submitTransaction() {
    const { electionId, channel, candidates } = this.run;
    // Reparte los votos entre candidatos; el desfase por worker evita que todos empiecen igual.
    const candidateId = candidates[(this.txIndex + this.workerIndex) % candidates.length];
    this.txIndex++;

    const nullifier = newNullifier();
    const signature = signToken(this.privateKey, electionId, nullifier);

    return this.sutAdapter.sendRequests({
      channel,
      contractId: 'voting',
      contractFunction: 'CastVote',
      contractArguments: [electionId, candidateId, nullifier, signature],
      invokerIdentity: this.invokerIdentity,
      readOnly: false,
    });
  }
}

module.exports.createWorkloadModule = () => new CastVoteWorkload();
