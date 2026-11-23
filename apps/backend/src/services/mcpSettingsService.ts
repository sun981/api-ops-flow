import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { DbContext } from '../db/index.js';
import { appSettings } from '../db/schema.js';
import { decryptText, encryptText } from '../security/crypto.js';

const KEY_MCP_ENABLED = 'mcp_enabled';
const KEY_MCP_TOKEN = 'mcp_token_encrypted';

async function getSetting(ctx: DbContext, key: string): Promise<string | null> {
  const row = await ctx.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  return row ? row.value : null;
}

async function setSetting(ctx: DbContext, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  const existing = await ctx.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  if (existing) {
    await ctx.db
      .update(appSettings)
      .set({ value, updatedAt: now })
      .where(eq(appSettings.key, key))
      .run();
  } else {
    await ctx.db.insert(appSettings).values({ key, value, updatedAt: now }).run();
  }
}

export async function getMcpSettings(ctx: DbContext): Promise<{
  enabled: boolean;
  token: string;
}> {
  const enabledRaw = await getSetting(ctx, KEY_MCP_ENABLED);
  let enabled = true;
  if (enabledRaw === null) {
    await setSetting(ctx, KEY_MCP_ENABLED, 'true');
  } else {
    enabled = enabledRaw === 'true';
  }

  const tokenEnc = await getSetting(ctx, KEY_MCP_TOKEN);
  let token: string;
  if (!tokenEnc) {
    token = `mcp_${crypto.randomBytes(24).toString('hex')}`;
    await setSetting(ctx, KEY_MCP_TOKEN, encryptText(token, ctx.dataDir));
  } else {
    token = decryptText(tokenEnc, ctx.dataDir);
  }

  return { enabled, token };
}

export async function setMcpEnabled(ctx: DbContext, enabled: boolean): Promise<{ enabled: boolean; token: string }> {
  await setSetting(ctx, KEY_MCP_ENABLED, enabled ? 'true' : 'false');
  return getMcpSettings(ctx);
}

export async function rotateMcpToken(ctx: DbContext): Promise<{ enabled: boolean; token: string }> {
  const token = `mcp_${crypto.randomBytes(24).toString('hex')}`;
  await setSetting(ctx, KEY_MCP_TOKEN, encryptText(token, ctx.dataDir));
  return getMcpSettings(ctx);
}
