# Future staging deployment

The base Compose services have no reload behavior. The staging overlay requires staging mode and an exact trusted proxy peer list. Use separate credentials, domains and volumes per environment. The future Ubuntu 24.04 staging host uses /opt/foodcom. Review the initial resource envelope against 2 vCPU, 8 GB and 30 GB under synthetic load. Start with one AI worker slot and the bounded process pools. Leave DB unexposed and protect the loopback API listener with local access policy.

Use the Nginx location snippets under infrastructure/nginx inside appropriate HTTPS server blocks for the current same-origin frontend paths. Reset the forwarded client-IP header at the trusted proxy. Ensure Uvicorn trusts only the proxy peer address it actually observes, which may be the Docker bridge peer rather than 127.0.0.1. Keep production documentation and diagnostic routes under the approved access policy.

For production, use a migration owner distinct from API and worker login roles. Grant CONNECT, schema USAGE and only required table DML. Keep audit records INSERT-only for normal mutations and grant protected audit reads as required by backend operations. Keep DDL, audit deletion, table ownership and backup/restore privileges with controlled operational roles. Override MIGRATION_DATABASE_URL for migrations and use distinct runtime service credentials via Compose overrides or secret injection. The local example uses a single owner credential for developer convenience.

After applying `0005_inquiries`, grant the API login `SELECT, INSERT, UPDATE, DELETE` on `inquiries`, `SELECT, INSERT` on `inquiry_notes`, and `SELECT, INSERT, DELETE` on `inquiry_reads`. The resume worker does not access these tables.

Production acceptance includes version-resolved dependencies and image pins, approved trust boundary and PDF controls, privacy and provider review, encrypted off-server backup with a verified restore, monitoring and load tests. No staging or production deployment is performed by this implementation.
