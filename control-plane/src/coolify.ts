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
  deploymentUuid?: string;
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

  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

export async function checkCoolifyHealth(
  config: CoolifyConfig
): Promise<{ ok: boolean; version?: string; error?: string }> {
  try {
    const url = `${config.baseUrl.replace(/\/$/, '')}/api/v1/version`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const version = (await res.text()).trim();
    return { ok: true, version };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unreachable',
    };
  }
}

/**
 * Ensure the `insforge` compose service is mapped to `domainUrl:7130` in Coolify.
 */
export async function ensureComposeDomain(
  config: CoolifyConfig,
  appUuid: string,
  domainUrl: string
): Promise<boolean> {
  const target = `${domainUrl}:7130`;
  try {
    await coolifyFetch(config, `/applications/${appUuid}`, {
      method: 'PATCH',
      body: JSON.stringify({
        docker_compose_domains: [{ name: 'insforge', domain: target }],
      }),
    });
    return true;
  } catch {
    try {
      await coolifyFetch(config, `/applications/${appUuid}`, {
        method: 'PATCH',
        body: JSON.stringify({
          docker_compose_domains: {
            insforge: { domain: target },
          },
        }),
      });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Provision an isolated InsForge Docker Compose stack in Coolify,
 * bind custom domain on port 7130 of the `insforge` service,
 * inject all secrets + S3 + global env vars, and trigger deployment.
 */
export async function provisionInsforgeOnCoolify(
  config: CoolifyConfig,
  opts: {
    name: string;
    slug: string;
    domainUrl: string;
    projectId: string;
    secrets: ProjectSecrets;
    extraEnv: Record<string, string>;
  }
): Promise<ProvisionResult> {
  const safeDescription = `InsForge project - ${opts.name}`.replace(
    /[^\p{L}\p{N}\s\-_.,!?()'"=+*/@&]/gu,
    ' '
  );
  // 1. Create Docker Compose application from sovereign repo
  const baseBody = {
    project_uuid: config.projectUuid,
    server_uuid: config.serverUuid,
    environment_name: config.environmentName,
    git_repository: config.gitRepository.replace(/\.git$/i, ''),
    git_branch: config.gitBranch,
    build_pack: 'dockercompose',
    base_directory: '/',
    docker_compose_location: '/deploy/coolify/docker-compose.yml',
    name: `insforge-${opts.slug}`,
    description: safeDescription,
    instant_deploy: false,
  };

  let created: { uuid: string };
  try {
    created = await coolifyFetch<{ uuid: string }>(
      config,
      '/applications/public',
      {
        method: 'POST',
        body: JSON.stringify({ ...baseBody, ports_exposes: '7130' }),
      }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('Coolify API 422') && msg.includes('ports_exposes')) {
      created = await coolifyFetch<{ uuid: string }>(
        config,
        '/applications/public',
        {
          method: 'POST',
          body: JSON.stringify(baseBody),
        }
      );
    } else {
      throw err;
    }
  }

  const appUuid = created.uuid;

  // 2. Attach custom domain to `insforge` service on internal port 7130
  await ensureComposeDomain(config, appUuid, opts.domainUrl);

  // 3. Inject all required + optional environment variables
  const envEntries: Array<{ key: string; value: string }> = [
    { key: 'SERVICE_URL_INSFORGE_7130', value: opts.domainUrl },
    { key: 'API_BASE_URL', value: opts.domainUrl },
    { key: 'VITE_API_BASE_URL', value: opts.domainUrl },
    { key: 'PROJECT_ID', value: opts.projectId },
    { key: 'JWT_SECRET', value: opts.secrets.jwtSecret },
    { key: 'ENCRYPTION_KEY', value: opts.secrets.encryptionKey },
    { key: 'POSTGRES_USER', value: 'postgres' },
    { key: 'POSTGRES_DB', value: 'insforge' },
    { key: 'POSTGRES_PASSWORD', value: opts.secrets.postgresPassword },
    { key: 'ROOT_ADMIN_USERNAME', value: 'admin' },
    { key: 'ROOT_ADMIN_PASSWORD', value: opts.secrets.rootAdminPassword },
    { key: 'INSFORGE_TELEMETRY_DISABLED', value: '1' },
  ];

  for (const [key, value] of Object.entries(opts.extraEnv)) {
    if (value !== undefined && value !== '') {
      envEntries.push({ key, value });
    }
  }

  await coolifyFetch(config, `/applications/${appUuid}/envs/bulk`, {
    method: 'PATCH',
    body: JSON.stringify({ data: envEntries }),
  });

  // 4. Trigger deployment
  const deployRes = await coolifyFetch<{
    deployments?: Array<{ deployment_uuid?: string }>;
  }>(config, `/deploy?uuid=${encodeURIComponent(appUuid)}`, {
    method: 'POST',
  });

  const deploymentUuid = deployRes.deployments?.[0]?.deployment_uuid;

  // 5. Coolify parses Git-based docker-compose.yml during the first deploy and
  // assigns an auto-generated domain. Once that deploy finishes, re-apply the
  // custom `insforge-<slug>` domain and trigger a fast config-only redeploy.
  if (deploymentUuid) {
    void finalizeComposeDomainAfterFirstDeploy(
      config,
      appUuid,
      deploymentUuid,
      opts.domainUrl
    );
  }

  return {
    applicationUuid: appUuid,
    domainUrl: opts.domainUrl,
    deploymentUuid,
  };
}

async function finalizeComposeDomainAfterFirstDeploy(
  config: CoolifyConfig,
  appUuid: string,
  deploymentUuid: string,
  domainUrl: string
): Promise<void> {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 10000));
    try {
      const dep = await coolifyFetch<{ status?: string }>(
        config,
        `/deployments/${deploymentUuid}`
      );
      if (dep.status === 'finished') {
        const ok = await ensureComposeDomain(config, appUuid, domainUrl);
        if (ok) {
          await redeployCoolifyApp(config, appUuid);
        }
        return;
      }
      if (dep.status === 'failed' || dep.status === 'cancelled-by-user') {
        return;
      }
    } catch {
      // ignore transient poll error
    }
  }
}

export async function getCoolifyAppStatus(
  config: CoolifyConfig,
  appUuid: string,
  expectedDomainUrl?: string
): Promise<{ status: string; fqdn?: string }> {
  const app = await coolifyFetch<{
    status?: string;
    fqdn?: string;
    docker_compose_domains?: string;
  }>(config, `/applications/${appUuid}`);

  let resolvedUrl = app.fqdn;
  if (!resolvedUrl && app.docker_compose_domains) {
    try {
      const parsed = JSON.parse(app.docker_compose_domains) as Record<
        string,
        { domain?: string }
      >;
      const raw = parsed?.insforge?.domain;
      if (raw) {
        resolvedUrl = raw.replace(/:7130$/, '');
      }
    } catch {
      // ignore
    }
  }

  if (expectedDomainUrl && resolvedUrl !== expectedDomainUrl) {
    await ensureComposeDomain(config, appUuid, expectedDomainUrl);
  }

  return {
    status: app.status ?? 'unknown',
    fqdn: resolvedUrl,
  };
}

export async function redeployCoolifyApp(
  config: CoolifyConfig,
  appUuid: string
): Promise<{ deploymentUuid?: string }> {
  const res = await coolifyFetch<{
    deployments?: Array<{ deployment_uuid?: string }>;
  }>(config, `/deploy?uuid=${encodeURIComponent(appUuid)}`, {
    method: 'POST',
  });
  return { deploymentUuid: res.deployments?.[0]?.deployment_uuid };
}

export async function deleteCoolifyApp(
  config: CoolifyConfig,
  appUuid: string
): Promise<void> {
  await coolifyFetch(
    config,
    `/applications/${appUuid}?delete_volumes=true&docker_cleanup=true&delete_configurations=true&delete_connected_networks=true`,
    {
      method: 'DELETE',
    }
  );
}
