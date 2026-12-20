import { existsSync, watch, type FSWatcher } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';

export interface DesignUpdateEvent {
  type: 'design-updated';
  filename: string;
  designId: string | null;
  timestamp: string;
}

export interface FontsUpdateEvent {
  type: 'fonts-updated';
  filename: string;
  timestamp: string;
}

export class DesignWatcher {
  private readonly designsDir: string;
  private readonly fontsDir: string;
  private readonly clients = new Set<ServerResponse>();
  private designWatcher: FSWatcher | null = null;
  private fontsWatcher: FSWatcher | null = null;
  private designDebounceTimer: NodeJS.Timeout | null = null;
  private fontsDebounceTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private pendingDesignFile = '';
  private pendingFontFile = '';

  constructor(rootDir: string) {
    this.designsDir = path.join(rootDir, 'designs');
    this.fontsDir = path.join(rootDir, 'assets', 'fonts');
  }

  start(): void {
    if (existsSync(this.designsDir) && !this.designWatcher) {
      this.designWatcher = watch(this.designsDir, { recursive: true }, (_eventType, rawFilename) => {
        const filename = rawFilename ? String(rawFilename).split(path.sep).join('/') : '';
        if (!filename || (!filename.endsWith('.svg') && !filename.endsWith('.json'))) {
          return;
        }
        this.pendingDesignFile = filename;
        if (this.designDebounceTimer) {
          clearTimeout(this.designDebounceTimer);
        }
        this.designDebounceTimer = setTimeout(() => {
          this.designDebounceTimer = null;
          this.broadcastDesignUpdate(this.pendingDesignFile);
        }, 150);
      });
    }

    if (existsSync(this.fontsDir) && !this.fontsWatcher) {
      this.fontsWatcher = watch(this.fontsDir, (_eventType, rawFilename) => {
        const filename = rawFilename ? String(rawFilename).split(path.sep).join('/') : '';
        const lower = filename.toLowerCase();
        if (
          !filename ||
          (lower !== 'manifest.json' && !lower.endsWith('.ttf') && !lower.endsWith('.otf'))
        ) {
          return;
        }
        this.pendingFontFile = filename;
        if (this.fontsDebounceTimer) {
          clearTimeout(this.fontsDebounceTimer);
        }
        this.fontsDebounceTimer = setTimeout(() => {
          this.fontsDebounceTimer = null;
          this.broadcastFontsUpdate(this.pendingFontFile);
        }, 200);
      });
    }

    if (!this.keepAliveTimer) {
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

  private broadcast(eventName: string, payload: unknown): void {
    const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(chunk);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  private broadcastDesignUpdate(filename: string): void {
    const parts = filename.split('/');
    const designId = parts.length > 1 ? parts[0] : parts[0]?.replace(/\.svg$/i, '') ?? null;
    const payload: DesignUpdateEvent = {
      type: 'design-updated',
      filename,
      designId,
      timestamp: new Date().toISOString(),
    };
    this.broadcast('design-updated', payload);
  }

  private broadcastFontsUpdate(filename: string): void {
    const payload: FontsUpdateEvent = {
      type: 'fonts-updated',
      filename,
      timestamp: new Date().toISOString(),
    };
    this.broadcast('fonts-updated', payload);
  }

  close(): void {
    if (this.designDebounceTimer) {
      clearTimeout(this.designDebounceTimer);
      this.designDebounceTimer = null;
    }
    if (this.fontsDebounceTimer) {
      clearTimeout(this.fontsDebounceTimer);
      this.fontsDebounceTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.designWatcher) {
      this.designWatcher.close();
      this.designWatcher = null;
    }
    if (this.fontsWatcher) {
      this.fontsWatcher.close();
      this.fontsWatcher = null;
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
