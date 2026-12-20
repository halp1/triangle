import type { LoggingLevel, Transport } from "../../src/classes/ribbon";

export interface LiveConfig {
  tokens: { a: string; b: string };
  poolSize: number;
  connectStaggerMs: number;
  testTimeoutMs: number;
  acquireTimeoutMs: number;
  transport: Transport;
  host: string;
  validate: boolean;
  logging: LoggingLevel;
  public: boolean;
}

const int = (name: string, fallback: number, min: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min)
    throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`);
  return value;
};

const oneOf = <T extends string>(
  name: string,
  values: readonly T[],
  fallback: T
): T => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!values.includes(raw as T))
    throw new Error(`${name} must be one of ${values.join(", ")}`);
  return raw as T;
};

const flag = (name: string, fallback: boolean) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw === "true";
};

export const loadConfig = (): LiveConfig => {
  const a = process.env.TOKEN_1;
  const b = process.env.TOKEN_2;
  if (!a || !b)
    throw new Error(
      "Live tests need TOKEN_1 and TOKEN_2 (two bot accounts). Put them in packages/triangle/.env.test, see .env.test.example."
    );
  if (a === b) throw new Error("TOKEN_1 and TOKEN_2 must be different");

  return {
    tokens: { a, b },
    poolSize: int("LIVE_POOL_SIZE", 2, 1),
    connectStaggerMs: int("LIVE_CONNECT_STAGGER_MS", 500, 0),
    testTimeoutMs: int("LIVE_TEST_TIMEOUT_MS", 90_000, 1000),
    acquireTimeoutMs: int("LIVE_ACQUIRE_TIMEOUT_MS", 600_000, 1000),
    transport: oneOf("LIVE_TRANSPORT", ["binary", "json"] as const, "binary"),
    host: process.env.LIVE_HOST || "tetr.io",
    validate: flag("LIVE_VALIDATE", true),
    logging: oneOf("LIVE_LOG", ["all", "error", "none"] as const, "error"),
    public: flag("LIVE_PUBLIC", false)
  };
};
