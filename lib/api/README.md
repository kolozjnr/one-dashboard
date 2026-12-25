# Frontend API integration

The Nest OpenAPI document is the contract source at `/api/v1/openapi.json`.
Start the backend, then run `npm run api:types` to regenerate
`lib/api/generated.ts`. Set `METRISPOT_OPENAPI_URL` to use a different backend
address.

UI requests go through `apiRequest` in `lib/api-client.ts`. It adds same-origin
credentials and CSRF handling, retries one expired session through the refresh
endpoint, unwraps the common API envelope, normalizes transport and API errors,
and accepts `AbortSignal` for cancellation. Mutations publish query invalidation
events using the stable keys in `query-keys.ts`.

TanStack Query is not currently a project dependency. Existing screens keep their
local request state and refetch on mutation; query-key and invalidation conventions
are ready for a query cache without forcing a new state-management dependency.
