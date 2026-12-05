# Imagen de Caliper para ejecutar el benchmark como Job dentro del clúster.
# Multi-arquitectura: amd64 (kind local) y arm64 (EKS Graviton) con docker buildx.
# No contiene credenciales: llegan en tiempo de ejecución por el Secret fabric-writer.
FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    FABRIC_CREDENTIALS_DIR=/etc/fabric/writer \
    BENCHMARK=smoke \
    HOLD_SECONDS=1800

WORKDIR /work

# Dependencias primero (capa cacheable). patches/ debe existir antes de npm ci:
# el postinstall (patch-package) aplica el parche de TLS mutuo a caliper-fabric.
COPY package.json package-lock.json ./
COPY patches ./patches
RUN npm ci --include=dev --no-audit --no-fund \
    && grep -q "clientTls" node_modules/@hyperledger/caliper-fabric/lib/connector-versions/peer-gateway/PeerGateway.js \
    && npm cache clean --force

COPY . .
RUN mkdir -p crypto reports \
    && chmod +x docker/entrypoint.sh \
    && npm test \
    && chown -R node:node /work

USER node
ENTRYPOINT ["/work/docker/entrypoint.sh"]
