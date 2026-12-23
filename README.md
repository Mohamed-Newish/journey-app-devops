# Journey App DevOps Project

A **production-style, end-to-end DevOps pipeline** for a full-stack web application, built and deployed on AWS using Docker, Kubernetes (EKS), Helm, and Jenkins CI/CD.

> **Live demo status:** The application was deployed and running on **AWS EKS** behind an AWS LoadBalancer. The environment has since been decommissioned (AWS account expired and the EKS cluster was deleted), so the public URL below is **no longer reachable**. The full infrastructure-as-code, Helm chart, and pipeline in this repository reproduce the exact deployment.
>
> ~~`http://a12dbdb2a78324118ba89471eb8275c4-e04e8f518750cc31.elb.eu-north-1.amazonaws.com/`~~ *(offline)*

---

## Architecture

```
                          GitHub push
                              │
                              ▼
                     ┌──────────────────┐
                     │  Jenkins Pipeline │
                     └──────────────────┘
                              │  build → push → deploy
                              ▼
            Docker Hub (obito991/backend, obito991/frontend)
                              │
                              ▼
                   ┌────────────────────────┐
                   │  Kubernetes (AWS EKS)   │
                   │                         │
   NGINX Ingress ──┤  /     → frontend (Nginx static)
                   │  /api  → backend (Node.js/Express)
                   │            │            │
                   │            ▼            │
                   │      PostgreSQL (in-cluster)
                   └────────────────────────┘
```

- **Frontend** — static site served by **Nginx** (`frontend/`).
- **Backend** — **Node.js / Express** API (`backend/server.js`) that connects to PostgreSQL via the `pg` pool using `DB_*` environment variables; the root route returns `SELECT NOW()` to prove DB connectivity.
- **Database** — **PostgreSQL** as a StatefulSet with a persistent volume, with credentials injected from a Kubernetes Secret.
- **Routing** — NGINX Ingress Controller: `/` → frontend, `/api` → backend.

---

## Tech Stack

| Category          | Tools                                   |
| ----------------- | --------------------------------------- |
| Frontend          | Nginx (static HTML)                     |
| Backend           | Node.js, Express, `pg`                  |
| Database          | PostgreSQL                              |
| Containerization  | Docker, Docker Compose                  |
| Orchestration     | Kubernetes (AWS EKS)                    |
| Packaging/Release | Helm                                    |
| CI/CD             | Jenkins (declarative pipeline), GitLab CI |
| Ingress           | NGINX Ingress Controller                |
| Cloud             | AWS (EC2 for Jenkins, EKS, LoadBalancer)|

---

## Repository Layout

```
frontend/            # Static site + Nginx config + Dockerfile
backend/             # Node.js/Express API + Dockerfile
helm/journey-app/    # Helm chart — the source of truth for deployment
k8s/manifests/       # Raw Kubernetes manifests (reference only)
docker-compose.yml   # Local development stack
.env.example         # Template for local environment variables
Jenkinsfile          # Jenkins pipeline (Docker Hub, EKS)
.gitlab-ci.yml       # GitLab CI pipeline (GitLab Container Registry)
```

> **Note:** Deployments are driven by the **Helm chart** (`helm/journey-app/`). The raw manifests in `k8s/manifests/` are kept for reference and are not what the pipeline applies.

---

## Local Development

Configuration is read from a `.env` file (git-ignored) via Docker Compose variable substitution.

```bash
# 1. Create your local env file from the template
cp .env.example .env        # adjust values if desired

# 2. Build and start the full stack
docker-compose up --build
```

| Service  | URL                      |
| -------- | ------------------------ |
| Frontend | http://localhost:5050    |
| Backend  | http://localhost:3000    |
| Postgres | localhost:5432 (in-network) |

Environment variables (see `.env.example`): `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`.

---

## CI/CD Pipeline (Jenkins)

The `Jenkinsfile` defines a fully automated pipeline triggered by a GitHub webhook on every push:

1. **Checkout** the repository.
2. **Verify environment** — Docker, AWS identity, `kubectl` nodes, Helm, project structure.
3. **Build** backend and frontend Docker images (tagged with the Jenkins `BUILD_NUMBER` and `latest`).
4. **Login & push** images to Docker Hub (`obito991/backend`, `obito991/frontend`).
5. **Deploy with Helm** — `helm upgrade --install` with image repository/tag overrides.
6. **Verify rollout** — waits on `kubectl rollout status` for both deployments, then prints pods/services/ingress.

The result is a **rolling update** with no manual steps. What keeps it free of downtime:

- **Two pods** each for frontend and backend, and `maxUnavailable: 0`: an old pod is removed only when a new one is ready.
- **Readiness probes:** the backend gets traffic only once it reaches the database (`/readyz`). Its liveness probe (`/healthz`) leaves the database out, because a restart wouldn't fix it.
- **Clean shutdown:** a pod keeps serving for 5 seconds while the Service takes it out, then the backend finishes its open requests on `SIGTERM`.

---

## CI/CD Pipeline (GitLab CI)

The same delivery flow also runs on GitLab CI (`.gitlab-ci.yml`), mirrored at [gitlab.com/mohamed-newish/journey-app-devops](https://gitlab.com/mohamed-newish/journey-app-devops):

| Stage  | Job | What it does |
| ------ | --- | ------------ |
| build  | `build-backend`, `build-frontend` | Run in parallel. Build each image with Docker-in-Docker (TLS) and push it to the project's GitLab Container Registry, tagged with the commit SHA. |
| deploy | `deploy` | Manual, `main` only. `helm upgrade --install --wait` with the new image tags, tracked as the `production` environment. |

Differences from the Jenkins setup:

- **No stored registry password.** Jobs log in with the short-lived `$CI_REGISTRY_*` job token.
- **No long-lived build agent.** Every job runs in a fresh container with a pinned image, so there is no environment check and no `docker logout` step.
- **Immutable tags.** Images are tagged with `$CI_COMMIT_SHORT_SHA`, so every deployment can be traced back to one commit.
- **Cluster access** comes from protected CI/CD variables (`KUBECONFIG` as a File variable, plus AWS credentials for EKS).

---

## Manual Deployment

Create the database Secret once per namespace. The password is generated and never printed or committed:

```bash
kubectl create secret generic journey-app-db \
  --from-literal=username=journey \
  --from-literal=password="$(openssl rand -hex 24)"
```

Then deploy the chart to any configured Kubernetes context:

```bash
helm upgrade --install journey-app ./helm/journey-app
```

The database needs a StorageClass. On EKS that means the EBS CSI driver; set `db.storage.className` if the cluster has no default class.

Override images at deploy time (as the pipeline does):

```bash
helm upgrade --install journey-app ./helm/journey-app \
  --set backend.image.repository=obito991/backend  --set backend.image.tag=<tag> \
  --set frontend.image.repository=obito991/frontend --set frontend.image.tag=<tag>
```

---

## Secrets Management

No password is stored in this repository or in the pipelines.

- **Kubernetes:** the chart reads the username and password from an existing Secret (`db.existingSecret`, default `journey-app-db`). It is created outside the chart, by hand or by a tool such as External Secrets. Both pipelines only check that it exists.
- **Local development:** the values live in `.env`, which is git-ignored.

PostgreSQL applies the password only when it creates its data folder. To change it later, change it in the database (`ALTER USER`) and in the Secret, then restart the backend.

---

## Author

**Mohamed Newish** — DevOps Engineer | Cloud · Kubernetes · CI/CD
