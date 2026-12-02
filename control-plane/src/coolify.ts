import type { ProjectSecrets } from './secrets.js';

export interface CoolifyConfig {
  baseUrl: string;
  accessToken: string;
  projectUuid: string;
  serverUuid: string;
  environmentName: string;
  gitRepository: string;
  gitBranch: string;
}

export interface ProvisionResult {
  applicationUuid: string;
  domainUrl: string;
}

async function coolifyFetch<T>(
  config: CoolifyConfig,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const url = `${config.baseUrl.replace(/\/$/, '')}/api/v1${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Coolify API ${res.status} on ${path}: ${body}`);
  }

  return (await res.json()) as T;
}

/**
 * Create a new InsForge Docker Compose application in Coolify,
 * inject all required environment variables, and trigger deployment.
 */
export async function provisionInsforgeOnCoolify(
  config: CoolifyConfig,
  opts: {
    name: string;
    slug: string;
    domainUrl: string;
    secrets: ProjectSecrets;
    s3Env?: Record<string, string>;
  }
): Promise<ProvisionResult> {
  // 1. Create Docker Compose application pointing to InsForge/InsForge
  const created = await coolifyFetch<{ uuid: string }>(
    config,
    '/applications/public',
    {
      method: 'POST',
      body: JSON.stringify({
        project_uuid: config.projectUuid,
        server_uuid: config.serverUuid,
        environment_name: config.environmentName,
        git_repository: config.gitRepository,
        git_branch: config.gitBranch,
        build_pack: 'dockercompose',
        docker_compose_location: '/deploy/coolify/docker-compose.yml',
        name: `insforge-${opts.slug}`,
        domains: opts.domainUrl,
        instant_deploy: false,
      }),
    }
  );

  const appUuid = created.uuid;

  // 2. Inject environment variables (bulk update)
  const envEntries: Array<{ key: string; value: string; is_preview?: boolean }> = [
    { key: 'API_BASE_URL', value: opts.domainUrl },
    { key: 'VITE_API_BASE_URL', value: opts.domainUrl },
    { key: 'JWT_SECRET', value: opts.secrets.jwtSecret },
    { key: 'ENCRYPTION_KEY', value: opts.secrets.encryptionKey },
    { key: 'POSTGRES_USER', value: 'postgres' },
    { key: 'POSTGRES_DB', value: 'insforge' },
    { key: 'POSTGRES_PASSWORD', value: opts.secrets.postgresPassword },
    { key: 'ROOT_ADMIN_USERNAME', value: 'admin' },
    { key: 'ROOT_ADMIN_PASSWORD', value: opts.secrets.rootAdminPassword },
    { key: 'INSFORGE_TELEMETRY_DISABLED', value: '1' },
  ];

  if (opts.s3Env) {
    for (const [key, value] of Object.entries(opts.s3Env)) {
      if (value) {
        envEntries.push({ key, value });
      }
    }
  }

  await coolifyFetch(config, `/applications/${appUuid}/envs/bulk`, {
    method: 'PATCH',
    body: JSON.stringify({ data: envEntries }),
  });

  // 3. Trigger deployment
  await coolifyFetch(config, `/deploy?uuid=${encodeURIComponent(appUuid)}`, {
    method: 'POST',
  });

  return {
    applicationUuid: appUuid,
    domainUrl: opts.domainUrl,
  };
}

/**
 * Fetch current application status from Coolify.
 */
export async function getCoolifyAppStatus(
  config: CoolifyConfig,
  appUuid: string
): Promise<{ status: string }> {
  return coolifyFetch<{ status: string }>(config, `/applications/${appUuid}`);
}

/**
 * Delete an InsForge application from Coolify.
 */
export async function deleteCoolifyApp(
  config: CoolifyConfig,
  appUuid: string
): Promise<void> {
  await coolifyFetch(config, `/applications/${appUuid}`, {
    method: 'DELETE',
  });
}
