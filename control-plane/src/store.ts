import fs from 'node:fs/promises';
import path from 'node:path';

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  domainUrl: string;
  coolifyAppUuid: string;
  rootAdminPassword: string;
  createdAt: string;
}

export class ProjectStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'projects.json');
  }

  async list(): Promise<ProjectRecord[]> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      return JSON.parse(raw) as ProjectRecord[];
    } catch {
      return [];
    }
  }

  async getBySlug(slug: string): Promise<ProjectRecord | undefined> {
    const items = await this.list();
    return items.find((p) => p.slug === slug);
  }

  async add(project: ProjectRecord): Promise<void> {
    const items = await this.list();
    items.unshift(project);
    await this.save(items);
  }

  async remove(slug: string): Promise<boolean> {
    const items = await this.list();
    const filtered = items.filter((p) => p.slug !== slug);
    if (filtered.length === items.length) return false;
    await this.save(filtered);
    return true;
  }

  private async save(items: ProjectRecord[]): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(items, null, 2), 'utf8');
  }
}
