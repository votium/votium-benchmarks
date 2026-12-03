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
npm install
npm run bind
cp ../.env.example ../.env   # y completar los valores
```

## Ejecución

```bash
cd caliper
npm run benchmark
```

El reporte queda en `caliper/reports/report.html`.

## Seguridad

`caliper/crypto/` contiene claves privadas de la red. Está excluido de git y nunca debe subirse.
