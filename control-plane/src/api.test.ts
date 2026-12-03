import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  InputValidationError,
  projectSummary,
  settingsResponse,
  validateSettingsPatch,
} from './api.js';
import {
  ControlPlaneStore,
  type GlobalSettings,
  type ProjectRecord,
} from './store.js';

const project: ProjectRecord & Record<string, string> = {
  id: 'project-id',
  name: 'Starter',
  slug: 'starter',
  domainUrl: 'https://starter.example.com',
  coolifyAppUuid: 'internal-coolify-id',
  s3Bucket: 'insforge-starter',
  createdAt: '2026-12-03T00:00:00.000Z',
  rootAdminPassword: 'must-not-leak',
  postgresPassword: 'must-not-leak',
  jwtSecret: 'must-not-leak',
};

const settings: GlobalSettings = {
  s3Enabled: true,
  s3EndpointUrl: 'https://s3.example.com',
  s3ConsoleUrl: 'https://console.example.com',
  s3Region: 'us-east-1',
  s3AccessKeyId: 'access-key',
  s3SecretAccessKey: 'secret-key',
  maxFileSize: '104857600',
  openrouterApiKey: 'openrouter-secret',
  googleClientId: 'google-client',
  googleClientSecret: 'google-secret',
  githubClientId: 'github-client',
  githubClientSecret: 'github-secret',
  discordClientId: 'discord-client',
  discordClientSecret: 'discord-secret',
  stripeTestSecretKey: 'stripe-test-secret',
  stripeLiveSecretKey: 'stripe-live-secret',
  vercelToken: 'vercel-secret',
  vercelTeamId: 'team-id',
  vercelProjectId: 'project-id',
};

test('project summaries never expose infrastructure identifiers or secrets', () => {
  const summary = projectSummary(project);
  const serialized = JSON.stringify(summary);

  assert.equal(serialized.includes('must-not-leak'), false);
  assert.equal(serialized.includes('internal-coolify-id'), false);
  assert.equal(summary.slug, 'starter');
});

test('settings responses expose only non-secret values and configuration flags', () => {
  const response = settingsResponse(settings);
  const serialized = JSON.stringify(response);

  assert.equal(serialized.includes('secret-key'), false);
  assert.equal(serialized.includes('openrouter-secret'), false);
  assert.equal(response.secretStatus.s3SecretAccessKey, true);
  assert.equal(response.settings.s3EndpointUrl, 'https://s3.example.com');
});

test('empty secret fields preserve current values while valid public fields update', () => {
  const patch = validateSettingsPatch({
    s3EndpointUrl: 'https://new-s3.example.com',
    s3SecretAccessKey: '',
    maxFileSize: '3000000',
  });

  assert.deepEqual(patch, {
    s3EndpointUrl: 'https://new-s3.example.com',
    maxFileSize: '3000000',
  });
});

test('settings validation rejects unknown fields and unsafe URL schemes', () => {
  assert.throws(
    () => validateSettingsPatch({ unexpected: 'value' }),
    InputValidationError
  );
  assert.throws(
    () => validateSettingsPatch({ s3EndpointUrl: 'file:///etc/passwd' }),
    InputValidationError
  );
});

test('legacy plaintext project credentials are scrubbed from persistent storage', async () => {
  const dataDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'insforge-control-plane-test-')
  );
  const projectsPath = path.join(dataDirectory, 'projects.json');
  await fs.writeFile(projectsPath, JSON.stringify([project]), 'utf8');

  const store = new ControlPlaneStore(dataDirectory);
  assert.equal(await store.scrubLegacyProjectSecrets(), 1);

  const persisted = await fs.readFile(projectsPath, 'utf8');
  assert.equal(persisted.includes('must-not-leak'), false);
  assert.equal((await store.listProjects())[0]?.slug, 'starter');
});
