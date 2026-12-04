'use strict';
/**
 * Workload de lectura: elections.GetElection(electionId).
 *
 * Es una consulta (evaluate): la responde un solo peer, sin endorsement de varias
 * organizaciones ni paso por el orderer. Sirve de línea base para comparar con CastVote.
 *
 * Argumentos de la ronda:
 *   invokerIdentity  identidad de la red de Caliper (por defecto org1-api)
 */
const { WorkloadModuleBase } = require('@hyperledger/caliper-core');
const { loadRun } = require('./lib/run-config');

class GetElectionWorkload extends WorkloadModuleBase {
  async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
    await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
    this.run = loadRun();
    this.invokerIdentity = (roundArguments && roundArguments.invokerIdentity) || 'org1-api';
  }

  async submitTransaction() {
    return this.sutAdapter.sendRequests({
      channel: this.run.channel,
      contractId: 'elections',
      contractFunction: 'GetElection',
      contractArguments: [this.run.electionId],
      invokerIdentity: this.invokerIdentity,
      readOnly: true,
    });
  }
}

module.exports.createWorkloadModule = () => new GetElectionWorkload();
