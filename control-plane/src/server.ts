import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  deleteCoolifyApp,
  getCoolifyAppStatus,
  provisionInsforgeOnCoolify,
  type CoolifyConfig,
} from './coolify.js';
import { generateProjectSecrets, slugifyProjectName } from './secrets.js';
import { ProjectStore } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = process.env.DATA_DIR ?? path.resolve(__dirname, '../data');
const BASE_DOMAIN = process.env.INSFORGE_BASE_DOMAIN ?? 'insforge.dallico.com';

const coolifyConfig: CoolifyConfig = {
  baseUrl: process.env.COOLIFY_BASE_URL ?? 'https://coolify.dallico.com',
  accessToken: process.env.COOLIFY_ACCESS_TOKEN ?? '',
  projectUuid: process.env.COOLIFY_PROJECT_UUID ?? '',
  serverUuid: process.env.COOLIFY_SERVER_UUID ?? '',
  environmentName: process.env.COOLIFY_ENVIRONMENT_NAME ?? 'production',
  gitRepository:
    process.env.INSFORGE_GIT_REPOSITORY ??
    'https://github.com/InsForge/InsForge.git',
  gitBranch: process.env.INSFORGE_GIT_BRANCH ?? 'main',
};

const s3Env: Record<string, string> = {
  S3_BUCKET: process.env.S3_BUCKET ?? '',
  S3_REGION: process.env.S3_REGION ?? '',
  S3_ENDPOINT_URL: process.env.S3_ENDPOINT_URL ?? '',
  S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID ?? '',
  S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY ?? '',
  S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE ?? 'true',
  S3_USE_PRESIGNED_URLS: process.env.S3_USE_PRESIGNED_URLS ?? 'true',
};

const store = new ProjectStore(DATA_DIR);
const app = express();
app.use(express.json());
app.use(express.static(path.resolve(__dirname, '../public')));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/projects', async (_req, res) => {
  const projects = await store.list();
  res.json({ projects });
});

app.post('/api/projects', async (req, res) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Project name is required' });
      return;
    }

    const slug = slugifyProjectName(name);
    if (!slug) {
      res.status(400).json({ error: 'Invalid project name' });
      return;
    }

    const existing = await store.getBySlug(slug);
    if (existing) {
      res.status(409).json({ error: `Project "${slug}" already exists` });
      return;
    }

    if (
      !coolifyConfig.accessToken ||
      !coolifyConfig.projectUuid ||
      !coolifyConfig.serverUuid
    ) {
      res.status(500).json({
        error:
          'Coolify is not configured (COOLIFY_ACCESS_TOKEN, COOLIFY_PROJECT_UUID, COOLIFY_SERVER_UUID required)',
      });
      return;
    }

    const secrets = generateProjectSecrets();
    const domainUrl = `https://${slug}.${BASE_DOMAIN}`;

    const result = await provisionInsforgeOnCoolify(coolifyConfig, {
      name,
      slug,
      domainUrl,
      secrets,
      s3Env,
    });

    const record = {
      id: crypto.randomUUID(),
      name,
      slug,
      domainUrl: result.domainUrl,
      coolifyAppUuid: result.applicationUuid,
      rootAdminPassword: secrets.rootAdminPassword,
      createdAt: new Date().toISOString(),
    };

    await store.add(record);
    res.status(201).json({ project: record });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Provisioning failed';
    res.status(500).json({ error: message });
  }
});

app.get('/api/projects/:slug/status', async (req, res) => {
  try {
    const project = await store.getBySlug(req.params.slug);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const status = await getCoolifyAppStatus(
      coolifyConfig,
      project.coolifyAppUuid
    );
    res.json({ status: status.status });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Status check failed';
    res.status(500).json({ error: message });
  }
});

app.delete('/api/projects/:slug', async (req, res) => {
  try {
    const project = await store.getBySlug(req.params.slug);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    await deleteCoolifyApp(coolifyConfig, project.coolifyAppUuid);
    await store.remove(project.slug);
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Delete failed';
    res.status(500).json({ error: message });
  }
});

app.listen(PORT, () => {
  console.log(`InsForge Control Plane listening on port ${PORT}`);
});
