import { parseToken } from "../../src/utils";

import { liveApi, restoreSocialBaseline } from "./baseline";
import { loadConfig } from "./env";
import { ClientPool, accounts } from "./pool";

import { afterAll, beforeAll } from "bun:test";

const config = loadConfig();
globalThis.__triangleLiveConfig = config;

beforeAll(async () => {
  const ids = {
    a: parseToken(config.tokens.a),
    b: parseToken(config.tokens.b)
  };
  if (ids.a === ids.b)
    throw new Error("TOKEN_1 and TOKEN_2 belong to the same account");

  const usernames = { a: "", b: "" };
  for (const account of accounts) {
    const me = await liveApi(config, account).users.me();
    if (me._id !== ids[account])
      throw new Error(
        `TOKEN_${account === "a" ? 1 : 2} does not match its user`
      );
    if (me.role !== "bot")
      throw new Error(
        `${me.username} is not a bot account. Live tests only run against bot accounts.`
      );
    if (me.bannedstatus !== "ok")
      throw new Error(
        `${me.username} is not in good standing (${me.bannedstatus})`
      );
    usernames[account] = me.username;
  }

  if (config.validate) {
    try {
      await import("../../src/utils/typia/functional/index.js");
    } catch {
      throw new Error(
        "LIVE_VALIDATE needs the typia validators. Run `bun run build:typia` first, or set LIVE_VALIDATE=0."
      );
    }
  }

  await restoreSocialBaseline(config, ids);

  globalThis.__trianglePool = new ClientPool(config, ids, usernames);
}, 60_000);

afterAll(async () => {
  const pool = globalThis.__trianglePool;
  if (!pool) return;
  await restoreSocialBaseline(config, pool.ids).catch((error) =>
    console.error("Failed to restore social baseline:", error)
  );
  await pool.drain();
}, 60_000);
