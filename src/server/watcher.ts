import { existsSync, watch, type FSWatcher } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

export interface DesignUpdateEvent {
  type: 'design-updated';
  filename: string;
  designId: string | null;
  timestamp: string;
}

export class DesignWatcher {
  private readonly designsDir: string;
  private readonly clients = new Set<ServerResponse>();
  private watcher: FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private pendingFilename = '';

  constructor(rootDir: string) {
    this.designsDir = path.join(rootDir, 'designs');
  }

  start(): void {
    if (!existsSync(this.designsDir) || this.watcher) {
      return;
    }

    this.watcher = watch(this.designsDir, { recursive: true }, (_eventType, rawFilename) => {
      const filename = rawFilename ? String(rawFilename).split(path.sep).join('/') : '';
      if (!filename || (!filename.endsWith('.svg') && !filename.endsWith('.json'))) {
        return;
      }
      this.pendingFilename = filename;
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.broadcastUpdate(this.pendingFilename);
      }, 150);
    });

    this.keepAliveTimer = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(': keep-alive\n\n');
        } catch {
          this.clients.delete(res);
        }
      }
    }, 30_000);
  }

  addClient(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    this.clients.add(res);

    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  private broadcastUpdate(filename: string): void {
    const parts = filename.split('/');
    const designId = parts.length > 1 ? parts[0] : parts[0]?.replace(/\.svg$/i, '') ?? null;
    const payload: DesignUpdateEvent = {
      type: 'design-updated',
      filename,
      designId,
      timestamp: new Date().toISOString(),
    };
    const chunk = `event: design-updated\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(chunk);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  close(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // ignore close errors
      }
    }
    this.clients.clear();
  }
}
