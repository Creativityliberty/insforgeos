import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  InputValidationError,
  projectSummary,
  settingsResponse,
  validateSettingsPatch,
} from './api.js';
import {
  checkCoolifyHealth,
  deleteCoolifyApp,
  getCoolifyAppStatus,
  provisionInsforgeOnCoolify,
  redeployCoolifyApp,
  type CoolifyConfig,
} from './coolify.js';
import { checkS3Health, ensureS3Bucket, type S3Config } from './s3.js';
import {
  applySecurityHeaders,
  readControlPlaneAuthConfig,
  requireControlPlaneAuth,
  requireTrustedMutation,
} from './security.js';
import { generateProjectSecrets, slugifyProjectName } from './secrets.js';
import { ControlPlaneStore, type GlobalSettings } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = process.env.DATA_DIR ?? '/app/data';
const BASE_DOMAIN = process.env.INSFORGE_BASE_DOMAIN ?? 'coolify.dallico.com';

const coolifyConfig: CoolifyConfig = {
  baseUrl: process.env.COOLIFY_BASE_URL ?? 'https://coolify.dallico.com',
  accessToken: process.env.COOLIFY_ACCESS_TOKEN ?? '',
  projectUuid: process.env.COOLIFY_PROJECT_UUID ?? '',
  serverUuid: process.env.COOLIFY_SERVER_UUID ?? '',
  environmentName: process.env.COOLIFY_ENVIRONMENT_NAME ?? 'production',
  gitRepository:
    process.env.INSFORGE_GIT_REPOSITORY ??
    'https://github.com/Creativityliberty/insforgeos.git',
  gitBranch: process.env.INSFORGE_GIT_BRANCH ?? 'main',
};

const defaultSettings: GlobalSettings = {
  s3Enabled: (process.env.S3_ENABLED ?? 'true') !== 'false',
  s3EndpointUrl: process.env.S3_ENDPOINT_URL ?? '',
  s3ConsoleUrl: process.env.S3_CONSOLE_URL ?? '',
  s3Region: process.env.S3_REGION ?? 'us-east-1',
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  maxFileSize: process.env.MAX_FILE_SIZE ?? '104857600',
  openrouterApiKey: process.env.OPENROUTER_API_KEY ?? '',
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
  githubClientId: process.env.GITHUB_CLIENT_ID ?? '',
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
  discordClientId: process.env.DISCORD_CLIENT_ID ?? '',
  discordClientSecret: process.env.DISCORD_CLIENT_SECRET ?? '',
  stripeTestSecretKey: process.env.STRIPE_TEST_SECRET_KEY ?? '',
  stripeLiveSecretKey: process.env.STRIPE_LIVE_SECRET_KEY ?? '',
  vercelToken: process.env.VERCEL_TOKEN ?? '',
  vercelTeamId: process.env.VERCEL_TEAM_ID ?? '',
  vercelProjectId: process.env.VERCEL_PROJECT_ID ?? '',
};

const store = new ControlPlaneStore(DATA_DIR);
const app = express();
const authConfig = readControlPlaneAuthConfig();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(applySecurityHeaders);
app.use(express.json({ limit: '64kb', strict: true }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use(requireControlPlaneAuth(authConfig));
app.use(requireTrustedMutation(authConfig));
app.use(express.static(path.resolve(__dirname, '../public')));

function toS3Config(settings: GlobalSettings): S3Config {
  return {
    endpointUrl: settings.s3EndpointUrl,
    region: settings.s3Region || 'us-east-1',
    accessKeyId: settings.s3AccessKeyId,
    secretAccessKey: settings.s3SecretAccessKey,
    consoleUrl: settings.s3ConsoleUrl,
  };
}

function sendInternalError(
  res: express.Response,
  event: string,
  error: unknown,
  publicMessage: string
): void {
  console.error(
    JSON.stringify({
      event,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    })
  );
  res.status(500).json({ error: publicMessage });
}

app.get('/api/system', async (_req, res) => {
  const settings = await store.getSettings(defaultSettings);
  let dataDirWritable = false;
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const probe = path.join(DATA_DIR, '.probe');
    await fs.writeFile(probe, 'ok', 'utf8');
    await fs.unlink(probe);
    dataDirWritable = true;
  } catch {
    dataDirWritable = false;
  }

  const [coolify, s3] = await Promise.all([
    checkCoolifyHealth(coolifyConfig),
    settings.s3Enabled
      ? checkS3Health(toS3Config(settings))
      : Promise.resolve({ configured: false, reachable: false, detail: 'Désactivé (volumes locaux)' }),
  ]);

  res.json({
    baseDomain: BASE_DOMAIN,
    gitRepository: coolifyConfig.gitRepository,
    coolify,
    persistentStorage: {
      path: DATA_DIR,
      writable: dataDirWritable,
    },
    s3: {
      ...s3,
      enabled: settings.s3Enabled,
      endpointUrl: settings.s3EndpointUrl,
      consoleUrl: settings.s3ConsoleUrl,
    },
  });
});

app.get('/api/settings', async (_req, res) => {
  const settings = await store.getSettings(defaultSettings);
  res.json(settingsResponse(settings));
});

app.put('/api/settings', async (req, res) => {
  try {
    const patch = validateSettingsPatch(req.body);
    const updated = await store.saveSettings(defaultSettings, patch);
    res.json(settingsResponse(updated));
  } catch (err) {
    if (err instanceof InputValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    sendInternalError(res, 'settings_save_failed', err, 'Failed to save settings.');
  }
});

app.get('/api/projects', async (req, res) => {
  const projects = await store.listProjects();
  if (req.query.live === '1' && coolifyConfig.accessToken) {
    const enriched = await Promise.all(
      projects.map(async (p) => {
        try {
          const st = await getCoolifyAppStatus(
            coolifyConfig,
            p.coolifyAppUuid
          );
          return {
            ...projectSummary(p),
            status: st.status,
            resolvedUrl: st.fqdn || p.domainUrl,
          };
        } catch {
          return {
            ...projectSummary(p),
            status: 'unknown',
            resolvedUrl: p.domainUrl,
          };
        }
      })
    );
    res.json({ projects: enriched });
    return;
  }
  res.json({ projects: projects.map(projectSummary) });
});

app.post('/api/projects', async (req, res) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > 80) {
      res.status(400).json({ error: 'Le nom du projet doit contenir entre 1 et 80 caractères.' });
      return;
    }

    const slug = slugifyProjectName(name);
    if (!slug) {
      res.status(400).json({ error: 'Nom de projet invalide' });
      return;
    }

    const existing = await store.getProjectBySlug(slug);
    if (existing) {
      res.status(409).json({ error: `Le projet "${slug}" existe déjà` });
      return;
    }

    if (
      !coolifyConfig.accessToken ||
      !coolifyConfig.projectUuid ||
      !coolifyConfig.serverUuid
    ) {
      res.status(500).json({
        error:
          'Coolify non configuré (COOLIFY_ACCESS_TOKEN, COOLIFY_PROJECT_UUID, COOLIFY_SERVER_UUID requis)',
      });
      return;
    }

    const settings = await store.getSettings(defaultSettings);
    const s3Cfg = toS3Config(settings);
    const projectId = crypto.randomUUID();
    const secrets = generateProjectSecrets();
    const domainUrl = `https://insforge-${slug}.${BASE_DOMAIN}`;
    let s3Bucket = '';

    // Auto-create dedicated S3 bucket per project when S3 is enabled & configured
    if (settings.s3Enabled && s3Cfg.endpointUrl && s3Cfg.accessKeyId && s3Cfg.secretAccessKey) {
      s3Bucket = `insforge-${slug}`;
      await ensureS3Bucket(s3Cfg, s3Bucket);
    }

    const extraEnv: Record<string, string> = {
      MAX_FILE_SIZE: settings.maxFileSize,
      OPENROUTER_API_KEY: settings.openrouterApiKey,
      GOOGLE_CLIENT_ID: settings.googleClientId,
      GOOGLE_CLIENT_SECRET: settings.googleClientSecret,
      GITHUB_CLIENT_ID: settings.githubClientId,
      GITHUB_CLIENT_SECRET: settings.githubClientSecret,
      DISCORD_CLIENT_ID: settings.discordClientId,
      DISCORD_CLIENT_SECRET: settings.discordClientSecret,
      STRIPE_TEST_SECRET_KEY: settings.stripeTestSecretKey,
      STRIPE_LIVE_SECRET_KEY: settings.stripeLiveSecretKey,
      VERCEL_TOKEN: settings.vercelToken,
      VERCEL_TEAM_ID: settings.vercelTeamId,
      VERCEL_PROJECT_ID: settings.vercelProjectId,
    };

    if (s3Bucket) {
      extraEnv.S3_BUCKET = s3Bucket;
      extraEnv.S3_REGION = settings.s3Region || 'us-east-1';
      extraEnv.S3_ENDPOINT_URL = settings.s3EndpointUrl;
      extraEnv.S3_ACCESS_KEY_ID = settings.s3AccessKeyId;
      extraEnv.S3_SECRET_ACCESS_KEY = settings.s3SecretAccessKey;
      extraEnv.S3_FORCE_PATH_STYLE = 'true';
      extraEnv.S3_USE_PRESIGNED_URLS = 'false';
      extraEnv.AWS_S3_BUCKET = s3Bucket;
      extraEnv.AWS_REGION = settings.s3Region || 'us-east-1';
      extraEnv.AWS_ACCESS_KEY_ID = settings.s3AccessKeyId;
      extraEnv.AWS_SECRET_ACCESS_KEY = settings.s3SecretAccessKey;
    }

    const result = await provisionInsforgeOnCoolify(coolifyConfig, {
      name,
      slug,
      domainUrl,
      projectId,
      secrets,
      extraEnv,
    });

    const record = {
      id: projectId,
      name,
      slug,
      domainUrl: result.domainUrl,
      coolifyAppUuid: result.applicationUuid,
      s3Bucket: s3Bucket || 'local (/insforge-storage)',
      createdAt: new Date().toISOString(),
    };

    await store.addProject(record);
    res.status(201).json({
      project: projectSummary(record),
      bootstrapCredentials: {
        username: 'admin',
        password: secrets.rootAdminPassword,
        notice: 'Shown once. Store it in a password manager or rotate it in Coolify.',
      },
    });
  } catch (err) {
    sendInternalError(res, 'project_provision_failed', err, 'Échec du provisionnement.');
  }
});

app.get('/api/projects/:slug/status', async (req, res) => {
  try {
    const project = await store.getProjectBySlug(req.params.slug);
    if (!project) {
      res.status(404).json({ error: 'Projet introuvable' });
      return;
    }
    const status = await getCoolifyAppStatus(
      coolifyConfig,
      project.coolifyAppUuid
    );
    res.json(status);
  } catch (err) {
    sendInternalError(res, 'project_status_failed', err, 'Status check failed.');
  }
});

app.post('/api/projects/:slug/redeploy', async (req, res) => {
  try {
    const project = await store.getProjectBySlug(req.params.slug);
    if (!project) {
      res.status(404).json({ error: 'Projet introuvable' });
      return;
    }
    const out = await redeployCoolifyApp(coolifyConfig, project.coolifyAppUuid);
    res.json({ ok: true, ...out });
  } catch (err) {
    sendInternalError(res, 'project_redeploy_failed', err, 'Redeploy failed.');
  }
});

app.delete('/api/projects/:slug', async (req, res) => {
  try {
    if (req.get('x-confirm-project') !== req.params.slug) {
      res.status(400).json({ error: 'Project deletion confirmation is missing.' });
      return;
    }
    const project = await store.getProjectBySlug(req.params.slug);
    if (!project) {
      res.status(404).json({ error: 'Projet introuvable' });
      return;
    }
    await deleteCoolifyApp(coolifyConfig, project.coolifyAppUuid);
    await store.removeProject(project.slug);
    res.json({ ok: true });
  } catch (err) {
    sendInternalError(res, 'project_delete_failed', err, 'Delete failed.');
  }
});

const scrubbedProjectCount = await store.scrubLegacyProjectSecrets();
if (scrubbedProjectCount > 0) {
  console.log(
    JSON.stringify({
      event: 'legacy_project_secrets_scrubbed',
      projectCount: scrubbedProjectCount,
    })
  );
}

app.listen(PORT, () => {
  console.log(
    `InsForgeOS Control Plane listening on port ${PORT} (authentication required)`
  );
});
