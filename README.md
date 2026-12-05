# votium-benchmarks

Evaluación del rendimiento de la red blockchain de Votium. Mediante **Hyperledger Caliper** se mide el throughput (TPS), la latencia y la tasa de éxito de las transacciones de votación (`CastVote`) sobre la red Hyperledger Fabric desplegada en AWS EKS. Los recursos de peers, orderers y CouchDB se monitorizan con **Prometheus** y **Grafana**.

---

## Índice

1. [¿Qué vamos a hacer?](#1-qué-vamos-a-hacer)
2. [¿Dónde se instala?](#2-dónde-se-instala)
3. [¿Por qué se instala ahí?](#3-por-qué-se-instala-ahí)
4. [Paso a paso de la ejecución](#4-paso-a-paso-de-la-ejecución)
5. [Prueba en local (kind)](#5-prueba-en-local-kind)
6. [Ejecución como Job (imagen Docker)](#6-ejecución-como-job-imagen-docker)
7. [Solución de problemas](#solución-de-problemas)
8. [Estructura del repositorio](#estructura)
9. [Red bajo prueba](#red-bajo-prueba)
10. [Detalles técnicos](#detalles-técnicos)
11. [Seguridad](#seguridad)

---

## 1. ¿Qué vamos a hacer?

Vamos a **medir cuánta carga de votación soporta la red blockchain de Votium** y con qué rapidez responde. Para eso, Hyperledger Caliper envía votos a la red de forma controlada, por ejemplo 10, 25, 50 o 100 votos por segundo, y mide tres cosas:

| Métrica | Pregunta que responde |
|---|---|
| **Throughput (TPS)** | ¿Cuántos votos por segundo confirma la red realmente? |
| **Latencia** | ¿Cuánto tarda un voto desde que se envía hasta que queda escrito en el ledger? |
| **Tasa de éxito** | ¿Cuántos votos fallan cuando la carga sube? |

**Se mide solo la red Fabric**, sin la API ni el frontend: Caliper habla directamente con los peers, igual que lo hace `votium-api` por dentro. El resultado responde a la pregunta *¿la blockchain es el cuello de botella del sistema, y a partir de qué carga?*

Cada ejecución sigue tres fases:

1. **Preparar:** crear en la blockchain una elección de prueba nueva, con 2 candidatos, e iniciarla.
2. **Medir:** enviar votos válidos a tasas crecientes, más una ronda de lecturas como referencia.
3. **Reportar:** Caliper genera un reporte HTML con las métricas de cada ronda.

---

## 2. ¿Dónde se instala?

Caliper se ejecuta **dentro del clúster de Kubernetes (EKS `votium-prod`), como un pod en el namespace `backend`**, el mismo namespace donde vive `votium-api`.

```
┌──────────────────────────── AWS · EKS votium-prod ────────────────────────────┐
│                                                                                │
│  namespace backend                          namespace fabric                   │
│  ┌──────────────────┐                       ┌──────────────────────────────┐   │
│  │  votium-api      │──┐                    │  peers Org1..Org5 + CouchDB  │   │
│  └──────────────────┘  │  gRPC + TLS mutuo  │  orderers Raft ×5            │   │
│  ┌──────────────────┐  ├──────────────────▶ │                              │   │
│  │  pod caliper  ◀──┼──┘  mismo camino      └──────────────────────────────┘   │
│  │  (temporal)      │                                                          │
│  └──────────────────┘                                                          │
│         ▲  Secret fabric-writer (identidad Org1, compartido con la API)        │
└─────────┼──────────────────────────────────────────────────────────────────────┘
          │ kubectl (crear pod, copiar proyecto, ejecutar, sacar reportes)
     ┌────┴────┐
     │ Bastión │  ◀── ssh desde tu PC
     └─────────┘
```

| Pieza | Dónde está | Para qué |
|---|---|---|
| **Tu PC** | Local | Escribir el código y subirlo a git. También para `npm test`, que no necesita la red |
| **Bastión** | EC2 en la VPC de AWS | Único punto de entrada al clúster. Desde aquí se ejecuta `kubectl` |
| **Pod `caliper`** | EKS, namespace `backend` | Donde **realmente se instala y ejecuta** Caliper (`npm ci`, `npm run benchmark`) |
| **Red Fabric** | EKS, namespace `fabric` | Lo que se está midiendo. No se modifica |

El pod es **temporal**: se crea para la sesión de pruebas y se borra al terminar.

---

## 3. ¿Por qué se instala ahí?

**¿Por qué no en tu PC?**
- Los peers no son accesibles desde internet; solo desde dentro de la VPC o del clúster.
- Aunque lo fueran, la latencia de tu conexión a AWS se mezclaría con la de la red, y estaríamos midiendo tu internet en vez de la blockchain.

**¿Por qué no en el bastión directamente?**
- Desde fuera del clúster solo se llega a los peers a través de **Traefik** (el ingress). Eso añade un salto a cada transacción que no existe en la ruta real de la aplicación.
- Los nombres internos (`org1-peer-gateway-svc.fabric.svc.cluster.local`) solo se resuelven dentro de Kubernetes.
- El bastión es una máquina pequeña y compartida; no es buena idea cargarla con miles de transacciones.

**¿Por qué en el namespace `backend`?**
- **Es exactamente el camino de `votium-api`:** mismo namespace, mismo endpoint (`org1-peer-gateway-svc:7051`) y mismo TLS mutuo. Lo que se mide es lo que vivirá la aplicación real.
- **Las credenciales ya están ahí:** el Secret `fabric-writer`, con la identidad de Org1, lo usa la API. No hay que copiar claves privadas a ningún sitio.
- **Los permisos de red ya existen:** la red Fabric solo acepta conexiones a los peers que vienen del namespace `backend` (NetworkPolicy `allow-backend-to-peers`). Desde otro namespace, la conexión se bloquearía.
- **Org1 es la única organización que puede votar:** el chaincode `voting.CastVote` solo acepta `Org1MSP`, y esa es la identidad del Secret.

**¿Por qué un pod temporal y no un servicio permanente?**
- El benchmark se lanza a mano, unas pocas veces. Un pod con `sleep infinity`, en el que entramos con `kubectl exec`, es lo más simple. Al borrarlo, desaparecen también las claves generadas.

---

## 4. Paso a paso de la ejecución

### Resumen

| Paso | Qué se hace | Dónde se ejecuta | Frecuencia |
|---|---|---|---|
| 0 | Comprobar prerrequisitos | Bastión | Cada sesión |
| 1 | Verificar namespace, endorsement y cuota | Bastión | Solo la primera vez |
| 2 | Crear el pod de Caliper | Bastión → `kubectl apply` | Cada sesión |
| 3 | Copiar el proyecto e instalar (`npm ci`) | Dentro del pod | Cada sesión |
| 4 | Pruebas offline (`npm test`) | Dentro del pod | Cada sesión |
| 5 | Generar la configuración de red | Dentro del pod | Cada sesión |
| 6 | **Prueba de humo**: 20 votos | Dentro del pod | Cada sesión, antes del benchmark |
| 7 | **Benchmark completo** (unos 6 min) | Dentro del pod | 3 a 5 veces |
| 8 | Sacar los reportes | Bastión ← `kubectl cp` | Al terminar |
| 9 | Borrar el pod | Bastión | Al terminar |

Todos los comandos "dentro del pod" se lanzan desde el bastión con `kubectl exec -n backend caliper -- <comando>`. No hace falta abrir una shell en el pod, aunque se puede: `kubectl exec -it -n backend caliper -- bash`.

Lo que ocurre dentro del pod en cada benchmark:

```
npm run benchmark
 ├─ 1. network   Secret fabric-writer ─▶ networks/votium-network.yaml + crypto/generated/*.pem
 ├─ 2. setup     CreateElection → RegisterCandidate ×2 → StartElection ─▶ crypto/election/run.json
 └─ 3. caliper   4 workers ── votos firmados ──▶ peer gateway Org1 ─▶ endorsement 3/4 orgs ─▶ orderers
                 └─▶ reports/castvote.html
```

### Paso 0 — Prerrequisitos

| Necesitas | Cómo comprobarlo |
|---|---|
| Bastión encendido y acceso SSH a él | `ssh <bastion>` |
| `kubectl` en el bastión apuntando al clúster | `kubectl config current-context` → `votium-prod` |
| Permisos para crear pods en `backend` | `kubectl auth can-i create pods -n backend` → `yes` |
| Red Fabric desplegada y sana | `kubectl get pods -n fabric` → peers, orderers y CouchDB `Running` |
| Secret de Org1 sincronizado por External Secrets | `kubectl get secret fabric-writer -n backend` |
| Este repositorio en el bastión | `git clone` o `scp` de `votium-benchmarks` (rama `develop`) |

> El Secret `fabric-writer` tiene las claves `api-identity.json`, `client-tls.json` y `connection.json`. Lo publica `votium-fabric-network/scripts/backend/export.sh` en AWS Secrets Manager (`votium/fabric/org1/*`), y External Secrets lo copia a Kubernetes.

### Paso 1 — Verificaciones de la red (solo la primera vez)

**1.1. Namespace de Fabric frente a la NetworkPolicy.**
La regla `allow-egress-to-fabric` de `votium-infrastructure/kubernetes/network-policies/backend.yaml` permite salir hacia el namespace `hyperledger-fabric`, pero la red se despliega en `fabric` (`votium-fabric-network/env/eks.yaml`). Compruébalo:

```bash
kubectl get ns --show-labels | grep -i fabric
kubectl get networkpolicy -n backend allow-egress-to-fabric -o yaml | grep -A2 matchLabels
```

Si no coinciden, el pod **no podrá conectar** a los peers. Hay que corregir la NetworkPolicy en `votium-infrastructure`.

**1.2. Política de endorsement desplegada** (opcional, para documentar en la tesis):

```bash
kubectl exec -n fabric deploy/<un-peer-de-org1> -- \
  peer lifecycle chaincode querycommitted -C votium-channel -n voting -O json
```

Debe mostrar `version 1.1.0`, `sequence 2` y la política `OutOf(3, ...)`.

**1.3. Recursos libres en `backend`.** La ResourceQuota del namespace permite en total `requests.cpu: 2` y `requests.memory: 4Gi`, y la API ya consume parte. El pod de Caliper pide `500m` y `1Gi`:

```bash
kubectl describe resourcequota quota -n backend
```

### Paso 2 — Crear el pod de Caliper

Guarda esto como `caliper-pod.yaml` en el bastión:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: caliper
  namespace: backend
  labels:
    app.kubernetes.io/name: caliper
    app.kubernetes.io/part-of: votium-benchmarks
spec:
  restartPolicy: Never
  nodeSelector:
    kubernetes.io/arch: arm64          # los nodos del clúster son Graviton
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000                    # usuario "node" de la imagen oficial
    runAsGroup: 1000
    fsGroup: 1000                      # permite leer el Secret montado
  containers:
    - name: caliper
      image: node:20-bookworm-slim     # Caliper 0.6.0 requiere Node 18–20
      command: ["sleep", "infinity"]   # se usa de forma interactiva con kubectl exec
      workingDir: /work
      env:
        - name: FABRIC_CREDENTIALS_DIR
          value: /etc/fabric/writer
        - name: HOME
          value: /work
      resources:
        requests: { cpu: 500m, memory: 1Gi }
        limits:   { cpu: "2",  memory: 2Gi }   # máximo que permite el LimitRange de backend
      volumeMounts:
        - { name: work, mountPath: /work }
        - { name: fabric-writer, mountPath: /etc/fabric/writer, readOnly: true }
  volumes:
    - name: work
      emptyDir: {}
    - name: fabric-writer
      secret:
        secretName: fabric-writer
        defaultMode: 0440
```

```bash
kubectl apply -f caliper-pod.yaml
kubectl wait --for=condition=Ready pod/caliper -n backend --timeout=120s
```

> **No lo programes en los nodos de los peers.** Si el pod comparte nodo con peers u orderers, les quita CPU y las mediciones salen peor de lo real. Comprueba en qué nodo quedó con `kubectl get pod caliper -n backend -o wide` y compáralo con `kubectl get pods -n fabric -o wide`. Si coincide, añade una regla de `podAntiAffinity` o un `nodeSelector` hacia otro node group.

### Paso 3 — Copiar el proyecto al pod e instalar

Desde la carpeta `votium-benchmarks/caliper` (en el bastión o en tu PC). Copia solo lo versionado, sin `node_modules`, claves ni reportes:

```bash
cd votium-benchmarks/caliper
COPYFILE_DISABLE=1 tar --exclude=node_modules --exclude=crypto --exclude=reports \
    --exclude=networks/votium-network.yaml -czf - * \
  | kubectl exec -i -n backend caliper -- tar -xzf - -C /work --no-same-permissions --no-overwrite-dir

kubectl exec -n backend caliper -- mkdir -p /work/crypto /work/reports
kubectl exec -n backend caliper -- npm ci
```

Sobre el comando de copia:
- Se empaqueta `*` y no `.`: si no, el `tar` del pod intenta cambiar los permisos de `/work`, que no le pertenece, y termina con `Cannot change mode ... Operation not permitted` (exit 2), aunque los archivos sí se copien.
- `COPYFILE_DISABLE=1` solo tiene efecto en **macOS**: evita que su `tar` añada archivos `._*` (AppleDouble) y atributos `com.apple.provenance`. En el bastión (Linux, GNU tar) no hace nada y no estorba. En Mac añade también `--no-xattrs`.
- Comprueba que no se coló ningún `._*`: `kubectl exec -n backend caliper -- find /work -name '._*' -not -path '*/node_modules/*'` no debe mostrar nada. Si aparecen, bórralos con `-delete`: rompen `npm test` (`SyntaxError` en `test/._vote-signature.test.js`) y pueden romper la carga de workloads.

`npm ci` tiene que:
- Descargar los paquetes de npm. La NetworkPolicy `allow-egress-https-aws` permite la salida al puerto 443.
- Mostrar **`Applying patches... @hyperledger/caliper-fabric@0.6.0 ✔`**. Si el parche no se aplica, la conexión fallará por TLS.

### Paso 4 — Pruebas offline

```bash
kubectl exec -n backend caliper -- npm test
```

Deben pasar las 5 pruebas de firma. Si alguna falla, no sigas.

### Paso 5 — Generar la configuración de red

```bash
kubectl exec -n backend caliper -- npm run network
```

Salida esperada:

```
build-network: networks/votium-network.yaml generado
  canal=votium-channel msp=Org1MSP peer=org1-peer-gateway-svc.fabric.svc.cluster.local:7051
  contratos=elections,candidates,voting identidad=org1-api
```

Comprueba que el `peer` apunta al namespace correcto (`.fabric.svc...`).

### Paso 6 — Prueba de humo (obligatoria antes del benchmark)

```bash
kubectl exec -n backend caliper -- npm run benchmark:smoke
```

Hace `network` + `setup` + 20 votos a 2 TPS + 20 lecturas. Al principio verás:

```
setup-election: bench-20261203153000 (...) en votium-channel
  CreateElection ✔
  RegisterCandidate cand-1 ✔
  RegisterCandidate cand-2 ✔
  StartElection ✔
setup-election: elección ACTIVE. crypto/election/run.json escrito
```

Al final, en la tabla de resultados de Caliper, **las dos rondas deben tener `Succ = 20` y `Fail = 0`**. El reporte queda **dentro del pod** en `/work/reports/smoke.html` (ver Paso 8). Si hay fallos, ve a [Solución de problemas](#solución-de-problemas).

### Paso 7 — Benchmark completo

```bash
kubectl exec -n backend caliper -- npm run benchmark 2>&1 | tee benchmark-$(date +%Y%m%d-%H%M).log
```

Qué se ve y dónde queda:
- Durante cada ronda, líneas de progreso cada 5 s (`Submitted / Succ / Fail / Unfinished`). Si `Unfinished` crece sin parar, la red no da abasto a esa tasa.
- Al terminar cada ronda, una tabla con esa ronda; al final, una **tabla resumen** de todas (Succ, Fail, Send Rate, latencias máx/mín/media, Throughput). Gracias al `tee` queda también en el `.log`, en tu máquina.
- El reporte HTML se escribe **dentro del pod** en `/work/reports/castvote.html`; hay que sacarlo con el Paso 8 **antes** de borrar el pod.

Volumen: `fixed-rate` reparte la tasa entre los 4 workers y envía sin esperar a que termine el voto anterior. 100 TPS = 100 votos por segundo durante 60 s (~6.000), no 100 a la vez. Una ejecución completa son unos 11.000 votos (calentamiento 150 + 600 + 1.500 + 3.000 + 6.000) y 1.500 lecturas.

Dura unos **6 minutos**: calentamiento de 30 s, cuatro rondas de 60 s, la lectura de 30 s y el setup. Mientras tanto, puedes observar los recursos de la red:

```bash
kubectl top pods -n fabric        # en otra terminal
```

Para la tesis, **repite el benchmark 3 a 5 veces** y reporta la media y la desviación estándar. Cada ejecución crea su propia elección, así que se pueden lanzar una detrás de otra.

### Paso 8 — Recuperar los reportes

```bash
kubectl exec -n backend caliper -- ls reports/
kubectl cp backend/caliper:/work/reports ./reports-$(date +%Y%m%d-%H%M)
```

Guarda junto a cada reporte la fecha, la rama y el commit de `votium-benchmarks`, y los parámetros de la red (`batch.timeout`, `max_message_count` y la política de endorsement).

### Paso 9 — Limpieza

```bash
kubectl delete pod caliper -n backend
```

Al borrar el pod desaparecen también las claves generadas (`emptyDir`). **Lo que queda en el ledger no se puede borrar**: las elecciones `bench-*` y sus votos son permanentes. No afectan a la aplicación, porque la API lista las elecciones desde PostgreSQL, pero sí hacen crecer el ledger y CouchDB.

> **Ojo:** el clúster se llama `votium-prod`. Si en algún momento hay elecciones reales en esa red, coordinen los benchmarks para no lanzarlos durante una votación real: la carga afecta a todos los usuarios del canal.

---

## 5. Prueba en local (kind)

Sirve para **validar todo antes de gastar tiempo en AWS**: TLS mutuo, permisos de Org1, firmas, setup de la elección y que el benchmark termine. **Los números no sirven para la tesis**: en local hay 1 peer por organización, todo corre en un solo PC (amd64) y no hay red real entre nodos.

Diferencias con EKS que hay que tener en cuenta:

| | EKS (`votium-prod`) | Local (kind) |
|---|---|---|
| Arquitectura | arm64 (Graviton); el bastión también es Linux arm64 | la del PC (amd64, o arm64 en Mac M) → **sin `nodeSelector` arm64** |
| Sistema desde donde se lanza | Linux (bastión) | Linux o macOS (ver nota de `tar` en el Paso 3) |
| Peers por org | 2 | 1 |
| NetworkPolicies | activas | desactivadas (`network_policies: false`) |
| Credenciales | Secret `fabric-writer` vía ExternalSecret | se crea a mano desde `make backend-export-files` |
| Endpoint en `connection.json` | `org1-peer-gateway-svc.fabric.svc.cluster.local:7051` | `org1-peer1.localho.st:443` (Traefik, **no resuelve dentro del clúster**) → se sobrescribe con `FABRIC_PEER_ENDPOINT` |

### Paso L1 — Levantar la red Fabric local

En `votium-fabric-network` (requiere Docker, kind, kubectl y jq; con bastante memoria para Docker):

```bash
make up ENV=local          # clúster kind + red Fabric + chaincodes
kubectl config use-context kind-votium-fabric
kubectl get pods -n fabric # todo Running antes de seguir
```

### Paso L2 — Exportar las credenciales de Org1 y crear el Secret

```bash
make backend-identities ENV=local   # si aún no existen las identidades del backend
make backend-export-files ENV=local OUT_DIR=/tmp/fabric-writer
# genera /tmp/fabric-writer/org1/{api-identity,client-tls,connection}.json

kubectl create namespace backend --dry-run=client -o yaml | kubectl apply -f -
kubectl -n backend create secret generic fabric-writer --from-file=/tmp/fabric-writer/org1/
rm -rf /tmp/fabric-writer            # contiene claves privadas
```

### Paso L3 — Preparar `caliper-pod-local.yaml` (sin selector arm64)

Guarda esto como `caliper-pod-local.yaml` en tu PC (por ejemplo en la raíz de `votium-benchmarks`, **sin commitearlo**). Es el pod del [Paso 2](#paso-2--crear-el-pod-de-caliper) con dos cambios: **sin** `nodeSelector` arm64 y **con** `FABRIC_PEER_ENDPOINT`, porque el `connection.json` local apunta a Traefik:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: caliper
  namespace: backend
spec:
  restartPolicy: Never
  securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 }
  containers:
    - name: caliper
      image: node:20-bookworm-slim
      command: ["sleep", "infinity"]
      workingDir: /work
      env:
        - { name: FABRIC_CREDENTIALS_DIR, value: /etc/fabric/writer }
        - { name: HOME, value: /work }
        - { name: FABRIC_PEER_ENDPOINT, value: org1-peer-gateway-svc.fabric.svc.cluster.local:7051 }   # solo en local
      resources:
        requests: { cpu: 500m, memory: 1Gi }
        limits:   { cpu: "2",  memory: 2Gi }
      volumeMounts:
        - { name: work, mountPath: /work }
        - { name: fabric-writer, mountPath: /etc/fabric/writer, readOnly: true }
  volumes:
    - { name: work, emptyDir: {} }
    - { name: fabric-writer, secret: { secretName: fabric-writer, defaultMode: 0440 } }
```

No hace falta ningún `.env`: los scripts leen las variables del entorno del proceso, y en el pod vienen de este bloque `env:`. El `.env.example` solo documenta cuáles existen.

El certificado TLS del peer incluye ese nombre en su SAN, así que **no** hace falta `FABRIC_PEER_HOST_ALIAS`.

```bash
kubectl config current-context        # debe ser kind-votium-fabric
kubectl apply -f caliper-pod-local.yaml
kubectl wait --for=condition=Ready pod/caliper -n backend --timeout=120s
kubectl exec -n backend caliper -- printenv | grep FABRIC_PEER   # debe salir la variable
```

Si cambias el YAML con el pod ya creado, **`kubectl apply` no cambia las variables de un pod en marcha**: hay que `kubectl delete pod caliper -n backend`, volver a aplicarlo y repetir la copia y el `npm ci` (el `/work` se pierde con el pod).

### Paso L4 — Ejecutar igual que en EKS

Los pasos [3](#paso-3--copiar-el-proyecto-al-pod-e-instalar) a [8](#paso-8--recuperar-los-reportes) son idénticos (copiar, `npm ci`, `npm test`, `npm run network`, `npm run benchmark:smoke`, `npm run benchmark`, `kubectl cp`). Criterio de éxito local:

- `npm run network` muestra el endpoint `org1-peer-gateway-svc…:7051`.
- El smoke test termina con **Succ 20 / Fail 0** en ambas rondas.
- `npm run benchmark` llega al final y genera `reports/castvote.html` (es normal que en local fallen transacciones a 50–100 TPS).

### Resultado de la validación local (4–5 de diciembre de 2026, kind en macOS)

| Paso | Resultado | Incidencia |
|---|---|---|
| Secret `fabric-writer` y pod | OK | El primer pod se creó sin `FABRIC_PEER_ENDPOINT` (`npm run network` mostraba `org1-peer1.localho.st:443`); se recreó con el YAML de arriba |
| Copia al pod | OK con avisos | `tar` de macOS: avisos `com.apple.provenance` y archivos `._*`; `Cannot change mode` en `/work` → comando del Paso 3 actualizado |
| `npm test` | 5/5 | Fallaba un "sexto test" que era `test/._vote-signature.test.js`; se resolvió borrando los `._*` |
| `npm run network` | OK | Endpoint `org1-peer-gateway-svc.fabric.svc.cluster.local:7051` |
| Smoke test | OK, `reports/smoke.html` generado | — |
| Benchmark completo | Falló al empezar la ronda 1: `Error: spawn ps ENOENT` | El monitor `process` de Caliper necesita `ps`, que no existe en `node:20-bookworm-slim`, y el pod no corre como root para instalarlo. **Corregido**: se quitó ese monitor de `castvote.yaml` (solo medía el propio proceso de Caliper; los recursos de la red vendrán de Prometheus). Antes de la corrección, `setup` y la conexión de los 4 workers sí funcionaron |
| Benchmark completo (sin monitor) | _pendiente de anotar_ | |

Para limpiar: `kubectl delete pod caliper -n backend` y, si se quiere borrar la red, `make down ENV=local` en `votium-fabric-network`.

---

## 6. Ejecución como Job (imagen Docker)

Alternativa al pod interactivo: el proyecto va **dentro de una imagen** (`caliper/Dockerfile`), y un **Job** de Kubernetes la ejecuta sin copiar archivos ni hacer `npm ci` en el clúster. El pod interactivo sigue siendo útil para depurar.

Qué hace la imagen al arrancar (`caliper/docker/entrypoint.sh`):

1. Según `BENCHMARK` ejecuta `npm run benchmark:smoke` (`smoke`, por defecto) o `npm run benchmark` (`castvote`). Ambos generan la red y crean una elección nueva antes de medir.
2. Muestra el resultado y el `electionId` usado.
3. Se queda vivo `HOLD_SECONDS` (1800 por defecto) para poder copiar los reportes con `kubectl cp`, ya que un pod terminado no lo permite.

La imagen **no contiene credenciales** (llegan por el Secret) y las claves generadas se guardan en un `emptyDir` en memoria. `npm ci` comprueba durante el build que el parche de TLS mutuo quedó aplicado y `npm test` corre en el build.

Manifiestos (Kustomize, requiere kubectl ≥ 1.21):

```
k8s/
├── base/job.yaml               # Job común (namespace backend, Secret fabric-writer, límites)
└── overlays/
    ├── local/                  # kind: imagen localhost:5000, FABRIC_PEER_ENDPOINT, sin arm64
    └── eks/                    # EKS: imagen en ECR, nodeSelector arm64
```

### En local (kind)

Con el Secret ya creado ([Paso L2](#paso-l2--exportar-las-credenciales-de-org1-y-crear-el-secret)):

```bash
cd votium-benchmarks/caliper
docker build -t localhost:5000/votium-caliper:0.1.0 .
docker push localhost:5000/votium-caliper:0.1.0       # registro local que crea votium-fabric-network

cd ..
kubectl apply -k k8s/overlays/local
kubectl logs -n backend -f job/caliper
kubectl cp backend/$(kubectl get pod -n backend -l job-name=caliper -o name | cut -d/ -f2):/work/reports ./reports
kubectl delete -k k8s/overlays/local                  # obligatorio antes de volver a lanzarlo
```

Para el benchmark completo, cambia `BENCHMARK` a `castvote` en `k8s/base/job.yaml` (o con un patch en el overlay) antes del `apply`.

### En EKS

1. Crear (una vez) un repositorio ECR `votium-caliper` en `us-east-1` y reemplazar `<ACCOUNT_ID>` en `k8s/overlays/eks/kustomization.yaml`.
2. Construir **para arm64**, porque los nodos son Graviton. El bastión también es Linux arm64 (Graviton), así que si construyes ahí la imagen sale nativa y basta `docker build` + `docker push`; `buildx --platform linux/arm64` solo hace falta desde un PC amd64:

   ```bash
   aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com
   docker buildx build --platform linux/arm64 -t <ACCOUNT_ID>.dkr.ecr.us-east-1.amazonaws.com/votium-caliper:0.1.0 --push caliper/
   ```

3. Desde el bastión: `kubectl apply -k k8s/overlays/eks`, y luego los mismos `logs`, `cp` y `delete` que en local.

> Verifica que el rol de los nodos de EKS puede descargar de ese repositorio ECR, y que el Job cabe en la cuota de `backend` (requests 500m / 1Gi) si `votium-api` está corriendo.

---

## Solución de problemas

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| `build-network: no se puede leer .../api-identity.json` | Secret no montado o External Secrets sin sincronizar | `kubectl get externalsecret fabric-writer -n backend` → debe estar `SecretSynced` |
| `14 UNAVAILABLE` / `connect ETIMEDOUT` | NetworkPolicy bloquea la salida (ver paso 1.1) o el peer está caído | Revisar el namespace en la NetworkPolicy; `kubectl get pods -n fabric` |
| `handshake failed` / `certificate required` | El parche de TLS mutuo no se aplicó | Repetir `npm ci` y comprobar `Applying patches...` |
| `Mutual tls requires caliper.sutOptions.clientTls` | `networks/votium-network.yaml` viejo o editado a mano | `npm run network` |
| `FORBIDDEN: El MSP ... no tiene permiso` | La identidad no es de Org1 | El Secret debe ser `fabric-writer` (Org1), no `fabric-auditor` (Org5) |
| `OUT_OF_WINDOW` | La elección terminó, o el reloj del pod va adelantado o atrasado respecto a los peers | Volver a ejecutar `npm run setup`; revisar la hora con `date -u` |
| `ELECTION_NOT_ACTIVE` | `run.json` apunta a una elección no iniciada | `npm run setup` |
| `INVALID_SIGNATURE` | La clave de `run.json` no es la de la elección del ledger | `npm run setup` para empezar de cero |
| `NULLIFIER_USED` | Nullifier repetido; no debería ocurrir | Avisar: indica un fallo en `newNullifier()` |
| `ENDORSEMENT_POLICY_FAILURE` | Menos de 3 de las orgs 1–4 tienen peers disponibles | Revisar los peers de Org1–Org4 |
| Muchos fallos por *timeout* en las rondas altas | La red está saturada. **Es un resultado, no un error** | Anotar el TPS donde empieza; es el punto de saturación |
| `Error: spawn ps ENOENT` al empezar la primera ronda | Un benchmark tiene `monitors: resource: - module: process`, que necesita `ps` (no está en la imagen slim) | Quitar el bloque `monitors` del benchmark. En un pod ya creado: `kubectl exec -n backend caliper -- sed -i '/^monitors:/,$d' benchmarks/castvote.yaml` |
| `npm run network` muestra `localho.st:443` (local) | El pod no tiene `FABRIC_PEER_ENDPOINT` | `printenv` en el pod; recrear el pod con el YAML del Paso L3 |
| `pods "caliper" not found` + `tar: Write error` | El pod no existe o `kubectl` apunta a otro clúster | `kubectl config current-context` y `kubectl get pods -n backend` |
| `SyntaxError` en `test/._*.js` / avisos `LIBARCHIVE.xattr.com.apple.provenance` | Copia hecha desde macOS sin `COPYFILE_DISABLE=1` | Borrar `._*` en el pod (ver Paso 3) y usar el comando de copia del Paso 3 |
| `Cannot change mode ... Operation not permitted` al copiar | `tar` intenta cambiar permisos de `/work` | Inofensivo; empaquetar `*` en vez de `.` |
| `OOMKilled` en el pod | Falta memoria para 4 workers | Bajar `workers.number` en el benchmark o subir `limits.memory` (máximo 2Gi) |

---

## Estructura

```
votium-benchmarks/
├── caliper/
│   ├── benchmarks/          # Rondas y tasas de carga (smoke.yaml, castvote.yaml)
│   ├── workloads/           # Generan las transacciones que mide Caliper
│   │   ├── castVote.js      #   escritura: voting.CastVote
│   │   ├── getElection.js   #   lectura:   elections.GetElection
│   │   └── lib/             #   firma de votos y lectura de run.json
│   ├── scripts/
│   │   ├── build-network.js     # genera networks/votium-network.yaml desde las credenciales de Org1
│   │   └── setup-election.js    # crea y activa la elección de prueba en el ledger
│   ├── patches/             # Parche de Caliper para TLS mutuo (se aplica solo en npm ci)
│   ├── Dockerfile           # Imagen para ejecutar como Job
│   ├── docker/entrypoint.sh #   elige smoke/castvote y espera para copiar reportes
│   ├── test/                # Pruebas offline (npm test)
│   ├── networks/            # votium-network.yaml GENERADO — no se versiona
│   ├── crypto/              # Claves y certificados GENERADOS — no se versiona
│   └── reports/             # Reportes HTML — no se versiona
├── k8s/                     # Job de Kubernetes (Kustomize: base + overlays local/eks)
├── monitoring/              # Prometheus y Grafana (pendiente)
└── docs/
```

## Red bajo prueba

| Elemento | Valor |
|---|---|
| Fabric | 2.5, peers con CouchDB |
| Organizaciones | 5 (Org1–Org5), 2 peers por organización |
| Orderers | 5, Raft. Bloque cada 2 s o cada 10 tx |
| Canal | `votium-channel` |
| Chaincode evaluado | `voting.CastVote`, endorsement `OutOf(3, Org1..Org4)` |
| Identidad del cliente | Org1MSP, la única con permiso para `CastVote` |
| Clúster | EKS `votium-prod` (`us-east-1`), nodos arm64 (Graviton) |

## Detalles técnicos

### Configuración de red generada

`networks/votium-network.yaml` **no se edita ni se versiona**: lo genera `scripts/build-network.js` a partir de los tres JSON de Org1, los mismos que usa `votium-api`. Escribe los PEM en `crypto/generated/` con permisos 600 y un resumen sin claves en `crypto/generated/connection.json`, que usa `setup-election.js`.

| Variable | Defecto | Uso |
|---|---|---|
| `FABRIC_CREDENTIALS_DIR` | `/etc/fabric/writer` | Directorio con los 3 JSON |
| `FABRIC_PEER_ENDPOINT` | el de `connection.json` | Sobrescribe `host:puerto` del peer |
| `FABRIC_PEER_HOST_ALIAS` | — | `ssl-target-name-override` si el host no coincide con el certificado del peer |

**En local** (red en kind), primero exporta las credenciales desde `votium-fabric-network` con `make backend-export-files OUT_DIR=<dir>` y luego:

```bash
FABRIC_CREDENTIALS_DIR=<dir>/org1 npm run benchmark:smoke
```

### Parche de TLS mutuo

Los peers exigen TLS mutuo (`CORE_PEER_TLS_CLIENTAUTHREQUIRED=true`), pero el conector peer-gateway de Caliper 0.6.0 no envía certificado de cliente y además rechaza `mutualTls`. El parche `patches/@hyperledger+caliper-fabric+0.6.0.patch`, que `patch-package` aplica en `postinstall`, añade la opción `caliper.sutOptions.clientTls` y crea el canal gRPC con `createSsl(ca, key, cert)`, igual que `votium-api`.

El parche está hecho para la versión exacta `0.6.0`: por eso se instala siempre con `npm ci` y `package-lock.json` está versionado.

### Preparación de la elección (`scripts/setup-election.js`)

1. Genera un par **RSA-2048** propio en `crypto/election/<id>/`.
2. `elections.CreateElection`, con una ventana que va de **ahora − 5 min** a **ahora + 6 h**.
3. `candidates.RegisterCandidate` × N. Solo funciona con la elección en `CREATED`.
4. `elections.StartElection`.
5. Escribe `crypto/election/run.json`, que leen todos los workers.

| Variable | Defecto |
|---|---|
| `ELECTION_CANDIDATES` | `2` |
| `ELECTION_DURATION_HOURS` | `6` |

### Workloads

| Workload | Función | Tipo | Qué ejercita |
|---|---|---|---|
| `workloads/castVote.js` | `voting.CastVote` | submit | Endorsement 3 de 4 orgs, 2 lecturas entre chaincodes, verificación RSA-PSS, escritura en CouchDB, orderer Raft |
| `workloads/getElection.js` | `elections.GetElection` | evaluate | Lectura en un solo peer (línea base) |

**Firma de los votos:** en producción la firma es ciega (RFC 9474), pero la firma final que recibe el chaincode es un RSASSA-PSS estándar (SHA-384, salt 48). El chaincode solo verifica esa firma final, así que el workload firma directamente con la clave de la elección de prueba (`workloads/lib/vote-signature.js`). Para la red, la transacción es idéntica a la de un elector real. `npm test` comprueba que la firma es compatible con la verificación del chaincode.

### Benchmarks

**`benchmarks/smoke.yaml`**: 1 worker, 20 votos a 2 TPS y 20 lecturas a 5 TPS.

**`benchmarks/castvote.yaml`**: 4 workers.

| Ronda | Carga | Duración |
|---|---|---|
| warmup | 5 TPS | 30 s (se descarta en el análisis) |
| castvote-10tps / 25 / 50 / 100 | 10, 25, 50 y 100 TPS | 60 s cada una |
| getelection-50tps | 50 TPS | 30 s |

Con `batch.timeout: 2s` y `max_message_count: 10`, por encima de ~5 TPS los bloques se cortan por cantidad (10 tx) y no por tiempo. Es un parámetro clave para interpretar la latencia.

### Scripts de npm

| Comando | Qué hace |
|---|---|
| `npm ci` | Instala versiones exactas y aplica el parche |
| `npm test` | Pruebas offline de la firma |
| `npm run network` | Genera la configuración de red |
| `npm run setup` | Crea y activa una elección nueva |
| `npm run benchmark:smoke` | `network` + `setup` + prueba de humo |
| `npm run benchmark` | `network` + `setup` + benchmark completo |

---

## Seguridad

- `caliper/crypto/` contiene **claves privadas de la red** (la identidad de Org1, que puede votar y administrar elecciones). Está excluido de git y **nunca debe subirse**, ni copiarse fuera del pod o del bastión.
- `networks/votium-network.yaml` solo contiene rutas, pero también se excluye porque es un archivo generado.
- Los reportes HTML no contienen claves y se pueden compartir.
