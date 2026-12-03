# Control plane security

The health endpoint (`/api/health`) is public for infrastructure probes. Every
other page and API route fails closed unless at least one control-plane
credential is configured.

## Required configuration

Set a long, unique `CONTROL_PLANE_ADMIN_PASSWORD` for browser access and/or a
separate `CONTROL_PLANE_API_TOKEN` for automation. Set
`CONTROL_PLANE_PUBLIC_URL` to the exact HTTPS origin served by Coolify so
same-origin mutation checks cannot be confused by proxy headers.

Never reuse the Coolify API token, PostgreSQL password, S3 secret, JWT secret or
an application password as a control-plane credential.

## API access

Browser access uses HTTP Basic authentication over HTTPS. Automation can use:

```text
Authorization: Bearer <CONTROL_PLANE_API_TOKEN>
```

Project lists and settings responses never include stored credentials. A newly
provisioned project's root-admin password is returned once in the authenticated
creation response; it is not saved in `projects.json`.

At startup, legacy project credentials are removed from `projects.json`. Their
authoritative copies remain in the corresponding Coolify application's
environment until the planned credential rotation.

State-changing browser requests must include:

```text
X-Control-Plane-Request: same-origin
```

Deletion also requires `X-Confirm-Project` with the exact project slug.

## Deployment checklist

1. Configure the control-plane credentials in Coolify before deploying.
2. Rotate the previously exposed Coolify token and S3 credentials.
3. Rotate each provisioned project's root, PostgreSQL, JWT and encryption
   secrets using an explicit maintenance window.
4. Confirm unauthenticated `/api/projects` and `/api/settings` return `401`.
5. Confirm authenticated project and settings responses contain no secret
   fields.
6. Keep the control plane behind HTTPS and restrict network access further when
   an identity-aware proxy or VPN is available.

Secrets already present in `settings.json` remain available to the provisioner
for compatibility. Move them to Coolify environment variables during rotation,
then replace the persisted file with non-secret settings only.
