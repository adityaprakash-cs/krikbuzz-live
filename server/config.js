import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  dbPath: process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'krikbuzz.db'),
  jwtSecret: process.env.JWT_SECRET || crypto.createHash('sha256').update(`krikbuzz-dev-${process.cwd()}`).digest('hex'),
  tokenTtlSeconds: Number(process.env.TOKEN_TTL_SECONDS || 60 * 60 * 24 * 7),
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'Admin@12345',
  adminName: process.env.ADMIN_NAME || 'Match Admin',
  simulatorIntervalMs: Math.min(Number(process.env.SIMULATOR_INTERVAL_MS || 2400), 3000),
  simulatorEnabled: process.env.SIMULATOR_ENABLED !== 'false',
  matchOversLimit: Number(process.env.MATCH_OVERS_LIMIT || 5),
  redisUrl: process.env.REDIS_URL || '',
  instanceId: process.env.INSTANCE_ID || `node-${process.pid}-${crypto.randomBytes(2).toString('hex')}`,
  chatRateLimitMax: 5,
  chatRateLimitWindowMs: 10_000,
  ai: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.1-8b-instruct:free',
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 6500),
  },
};

export function hasExternalLLM() {
  return Boolean(config.ai.geminiApiKey || config.ai.groqApiKey || config.ai.openrouterApiKey);
}

export function getActiveLLMProvider() {
  if (config.ai.geminiApiKey) return 'gemini';
  if (config.ai.groqApiKey) return 'groq';
  if (config.ai.openrouterApiKey) return 'openrouter';
  return 'grounded-local';
}
