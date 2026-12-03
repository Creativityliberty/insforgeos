import fs from 'node:fs/promises';
import path from 'node:path';

const LEGACY_PROJECT_SECRET_KEYS = [
  'rootAdminPassword',
  'postgresPassword',
  'jwtSecret',
  'encryptionKey',
] as const;

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  domainUrl: string;
  coolifyAppUuid: string;
  s3Bucket: string;
  createdAt: string;
}

export interface GlobalSettings {
  s3Enabled: boolean;
  s3EndpointUrl: string;
  s3ConsoleUrl: string;
  s3Region: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  maxFileSize: string;
  openrouterApiKey: string;
  googleClientId: string;
  googleClientSecret: string;
  githubClientId: string;
  githubClientSecret: string;
  discordClientId: string;
  discordClientSecret: string;
  stripeTestSecretKey: string;
  stripeLiveSecretKey: string;
  vercelToken: string;
  vercelTeamId: string;
  vercelProjectId: string;
}

function toProjectRecord(project: Record<string, unknown>): ProjectRecord {
  return {
    id: String(project.id ?? ''),
    name: String(project.name ?? ''),
    slug: String(project.slug ?? ''),
    domainUrl: String(project.domainUrl ?? ''),
    coolifyAppUuid: String(project.coolifyAppUuid ?? ''),
    s3Bucket: String(project.s3Bucket ?? ''),
    createdAt: String(project.createdAt ?? ''),
  };
}

export class ControlPlaneStore {
  private readonly projectsPath: string;
  private readonly settingsPath: string;

  constructor(private readonly dataDir: string) {
    this.projectsPath = path.join(dataDir, 'projects.json');
    this.settingsPath = path.join(dataDir, 'settings.json');
  }

  getDataDir(): string {
    return this.dataDir;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    try {
      const raw = await fs.readFile(this.projectsPath, 'utf8');
      const parsed = JSON.parse(raw) as Array<Record<string, unknown>>;
      return parsed.map(toProjectRecord);
    } catch {
      return [];
    }
  }

  async getProjectBySlug(slug: string): Promise<ProjectRecord | undefined> {
    const items = await this.listProjects();
    return items.find((p) => p.slug === slug);
  }

  async addProject(project: ProjectRecord): Promise<void> {
    const items = await this.listProjects();
    items.unshift(project);
    await this.saveJson(this.projectsPath, items);
  }

  async updateProject(
    slug: string,
    patch: Partial<ProjectRecord>
  ): Promise<ProjectRecord | undefined> {
    const items = await this.listProjects();
    const idx = items.findIndex((p) => p.slug === slug);
    if (idx === -1) return undefined;
    items[idx] = { ...items[idx], ...patch };
    await this.saveJson(this.projectsPath, items);
    return items[idx];
  }

  async removeProject(slug: string): Promise<boolean> {
    const items = await this.listProjects();
    const filtered = items.filter((p) => p.slug !== slug);
    if (filtered.length === items.length) return false;
    await this.saveJson(this.projectsPath, filtered);
    return true;
  }

  /**
   * Legacy versions stored generated infrastructure credentials in
   * projects.json only to display them in the browser. Coolify already owns
   * those values, so remove the redundant plaintext copies on startup.
   */
  async scrubLegacyProjectSecrets(): Promise<number> {
    try {
      const raw = await fs.readFile(this.projectsPath, 'utf8');
      const parsed = JSON.parse(raw) as Array<Record<string, unknown>>;
      const affected = parsed.filter((project) =>
        LEGACY_PROJECT_SECRET_KEYS.some((key) => key in project)
      ).length;
      if (affected > 0) {
        await this.saveJson(this.projectsPath, parsed.map(toProjectRecord));
      }
      return affected;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  async getSettings(defaults: GlobalSettings): Promise<GlobalSettings> {
    try {
      const raw = await fs.readFile(this.settingsPath, 'utf8');
      const saved = JSON.parse(raw) as Partial<GlobalSettings>;
      return { ...defaults, ...saved };
    } catch {
      return { ...defaults };
    }
  }

  async saveSettings(
    defaults: GlobalSettings,
    patch: Partial<GlobalSettings>
  ): Promise<GlobalSettings> {
    const current = await this.getSettings(defaults);
    const merged: GlobalSettings = { ...current, ...patch };
    await this.saveJson(this.settingsPath, merged);
    return merged;
  }

  private async saveJson(filePath: string, data: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(data, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(temporaryPath, filePath);
  }
}
