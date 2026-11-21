export interface ReadRecord {
  path: string;
  sha256: string;
  mtimeMs: number;
}

export class ReadTracker {
  private records = new Map<string, ReadRecord>();

  record(relPath: string, sha256: string, mtimeMs: number): void {
    const key = relPath.replace(/\\/g, "/");
    this.records.set(key, { path: key, sha256, mtimeMs });
  }

  get(relPath: string): ReadRecord | undefined {
    const key = relPath.replace(/\\/g, "/");
    return this.records.get(key);
  }

  has(relPath: string): boolean {
    const key = relPath.replace(/\\/g, "/");
    return this.records.has(key);
  }

  remove(relPath: string): void {
    const key = relPath.replace(/\\/g, "/");
    this.records.delete(key);
  }

  clear(): void {
    this.records.clear();
  }
}

export const defaultReadTracker = new ReadTracker();
