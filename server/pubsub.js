import EventEmitter from 'node:events';
import { config } from './config.js';

/**
 * Pub/Sub abstraction for fanning out match events across WebSocket hubs.
 * Uses an in-process bus by default and seamlessly switches to Redis pub/sub
 * (when REDIS_URL is configured and the `redis` package is installed) so
 * multiple API/WS instances stay synchronized (G1).
 */
export class PubSubBus {
  constructor(redisUrl = config.redisUrl, instanceId = config.instanceId) {
    this.redisUrl = redisUrl;
    this.instanceId = instanceId;
    this.local = new EventEmitter();
    this.local.setMaxListeners(0);
    this.mode = 'local';
    this.pubClient = null;
    this.subClient = null;
    this.subscribedChannels = new Set();
  }

  async init() {
    if (!this.redisUrl) {
      this.mode = 'local';
      return this.mode;
    }
    try {
      const redisMod = await import('redis');
      this.pubClient = redisMod.createClient({ url: this.redisUrl });
      this.subClient = this.pubClient.duplicate();
      this.pubClient.on('error', (err) => {
        console.error('[pubsub] Redis publisher error:', err.message);
      });
      this.subClient.on('error', (err) => {
        console.error('[pubsub] Redis subscriber error:', err.message);
      });
      await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
      this.mode = 'redis';
      console.log(`[pubsub] Connected to Redis at ${this.redisUrl} (instance=${this.instanceId})`);
    } catch (err) {
      console.warn(
        `[pubsub] Redis unavailable (${err.message}); falling back to local EventEmitter bus.`,
      );
      this.pubClient = null;
      this.subClient = null;
      this.mode = 'local';
    }
    return this.mode;
  }

  async subscribe(channel, handler) {
    this.local.on(channel, handler);
    if (this.mode === 'redis' && this.subClient && !this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      await this.subClient.subscribe(channel, (raw) => {
        try {
          const envelope = JSON.parse(raw);
          this.local.emit(channel, envelope.payload, envelope.origin);
        } catch {
          // ignore malformed message
        }
      });
    }
  }

  async publish(channel, payload) {
    if (this.mode === 'redis' && this.pubClient) {
      const envelope = JSON.stringify({
        origin: this.instanceId,
        payload,
      });
      await this.pubClient.publish(channel, envelope);
      return;
    }
    this.local.emit(channel, payload, this.instanceId);
  }

  async close() {
    if (this.subClient) {
      try {
        await this.subClient.quit();
      } catch {
        // ignore
      }
    }
    if (this.pubClient) {
      try {
        await this.pubClient.quit();
      } catch {
        // ignore
      }
    }
    this.local.removeAllListeners();
  }
}
