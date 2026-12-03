# votium-benchmarks

Evaluación del rendimiento de la red blockchain de Votium. Mediante **Hyperledger Caliper** se mide el throughput (TPS), la latencia y la tasa de éxito de las transacciones de votación (`CastVote`) sobre la red Hyperledger Fabric desplegada en AWS EKS. Los recursos de peers, orderers y CouchDB se monitorizan con **Prometheus** y **Grafana**.

## Estructura

```
votium-benchmarks/
├── caliper/
│   ├── networks/      # Conexión a la red Fabric (canal, chaincodes, identidad Org1)
│   ├── benchmarks/    # Rondas y tasas de carga (TPS)
│   ├── workloads/     # Módulos que generan las transacciones (setup, CastVote)
│   ├── scripts/       # Utilidades (generar claves, copiar certificados)
│   ├── crypto/        # Certificados y claves — NO se versiona
│   └── reports/       # Reportes HTML de cada ejecución — NO se versiona
├── monitoring/
│   ├── prometheus/    # Configuración de scraping de peers y orderers
│   └── grafana/       # Dashboards exportados en JSON
└── docs/              # Metodología y resultados
```

## Red bajo prueba

| Elemento | Valor |
|---|---|
| Fabric | 2.5 (peers con CouchDB) |
| Organizaciones | 5 (Org1–Org5), 2 peers por organización |
| Orderers | 5, Raft (bloque cada 2 s o 10 tx) |
| Canal | `votium-channel` |
| Chaincode evaluado | `voting.CastVote` — endorsement `OutOf(3, Org1..Org4)` |
| Identidad del cliente | Org1MSP (única con permiso para `CastVote`) |

## Requisitos

- Node.js 20 (`nvm use`)
- Acceso de red a los peers (ejecutar desde una EC2 en la misma VPC que EKS)
- Identidad cliente de Org1MSP y certificado TLS de la CA en `caliper/crypto/`

## Instalación

```bash
cd caliper
npm ci        # instala Caliper + conector fabric-gateway y aplica patches/ (TLS mutuo)
```

## Configuración de red

`networks/votium-network.yaml` **se genera**; no se edita ni se versiona. Se construye con las
mismas credenciales de Org1 que usa `votium-api` (Secret `fabric-writer` del namespace `backend`,
tres JSON publicados por `votium-fabric-network/scripts/backend/export.sh`):

```bash
FABRIC_CREDENTIALS_DIR=/etc/fabric/writer npm run network   # en el pod (valor por defecto)
FABRIC_CREDENTIALS_DIR=./crypto/org1 npm run network        # en local
```

Los PEM se escriben en `crypto/generated/` con permisos 600.

### Parche de TLS mutuo

Los peers exigen TLS mutuo (`CORE_PEER_TLS_CLIENTAUTHREQUIRED=true`), pero el conector
peer-gateway de Caliper 0.6.0 no envía certificado de cliente. `patches/@hyperledger+caliper-fabric+0.6.0.patch`
(aplicado por `patch-package` en `postinstall`) añade la opción `caliper.sutOptions.clientTls`
y crea el canal gRPC con `createSsl(ca, key, cert)`, igual que `votium-api`.

## Ejecución

Se ejecuta como un pod (Job de Kubernetes) en el namespace `backend`, para conectar al peer
gateway de Org1 por el mismo camino que la API, sin pasar por Traefik.

```bash
cd caliper
npm run benchmark   # genera la red (prebenchmark) y lanza Caliper
```

El reporte queda en `caliper/reports/report.html`.

## Seguridad

`caliper/crypto/` contiene claves privadas de la red. Está excluido de git y nunca debe subirse.
