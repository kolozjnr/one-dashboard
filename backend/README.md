# Metrispot backend

NestJS modular monolith for the Metrispot application. The Next.js app remains the frontend; this service owns persistent data, authentication, authorization, provider integrations, and background work.

## Requirements

- Node.js 20 or later
- PostgreSQL
- Redis

## Local setup

```powershell
Copy-Item .env.example .env
npm install
npm run prisma:generate
npm run prisma:migrate:dev
npm run db:seed
npm run start:dev
```

Set local PostgreSQL and Redis credentials in `.env` before running the local migration. The API listens on port 4100 by default (override with `PORT`), uses the `/api/v1` prefix, and serves the OpenAPI UI at `/docs`.

`GET /api/v1/health` checks PostgreSQL and Redis and returns only safe dependency status values. `GET /api/v1/admin/system-health` provides the detailed, permission-protected operational report.

## Production deployment

Treat `.env.example` as a development template, not a production configuration. The application validates required settings at startup, including `APP_BASE_URL`, `CORS_ORIGIN`, `DATABASE_URL`, `REDIS_URL`, and a `JWT_SECRET` of at least 32 characters. Production also requires an HTTPS public `APP_BASE_URL`, an email sender, and `SMTP_URL` when SMTP is selected. Configure versioned payment and integration encryption keys in the deployment secret manager before enabling those features; provider OAuth credentials are optional only when that provider is not offered.

For each release:

1. Build from the committed lockfile with `npm ci`, `npm run prisma:generate`, and `npm run build`.
2. Review pending SQL migrations and take a recoverable database backup/snapshot before applying them. Deploy schema changes with `npx prisma migrate deploy`; never use `prisma migrate reset` on a persistent environment.
3. Run `npm run db:seed` only for an approved initial bootstrap. The seed updates plan data and feature assignments, so do not run it automatically on every deploy.
4. Start the API with `npm start`. BullMQ notification, report, and website-event workers are registered in the Nest application and use the configured Redis service.
5. Probe `/api/v1/health` for API/database/Redis availability. Use the administrator-only `/api/v1/admin/system-health` report for queue and provider configuration status; a missing or unimplemented provider is not operational.

The repository does not configure a production backup schedule, prove a restore, or integrate an error-monitoring service. Configure database backups and restore drills with the database operator, set Redis persistence/availability to match queue durability requirements, and connect centralized log/error monitoring before declaring a deployment production-ready. Request logs include correlation IDs; avoid placing secrets in log messages.

Run `npm test` from this directory for the backend build and configured tests. Those tests are primarily unit tests with mocked dependencies. Live PostgreSQL migration application, Redis/worker operation, email delivery, payment webhooks, and OAuth callback flows must be verified in a controlled deployment environment using real integrations before they can be considered production-ready.
