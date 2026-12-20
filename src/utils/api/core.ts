import { pack } from "..";

import { type APIDefaults } from ".";

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const cleanup = async () => {
  const root = path.join(os.homedir(), ".trianglejs", "errors");
  try {
    const files = await fs.readdir(root);

    for (const file of files) {
      if (
        /^\d+\.html$/.test(file) &&
        Date.now() - new Date(parseInt(file.split(".")[0])).getTime() >
          1000 * 60 * 60 * 24 * 7
      ) {
        await fs
          .rm(path.join(root, file), { recursive: true, force: true })
          .catch(() => null);
      }
    }
  } catch {
    /* empty */
  }
};
/** Best effort: a read-only home directory must not turn an HTTP error into a filesystem error */
const saveErrorPage = async (now: number, text: string) => {
  try {
    const dir = path.join(os.homedir(), ".trianglejs", "errors");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${now}.html`), text);
  } catch {
    /* empty */
  }
};

export type Res<T = any> =
  | { success: false; error: { msg: string; [key: string]: any } }
  | ({ success: true } & T);

/** How long a request may wait for response headers before it is retried */
export const REQUEST_TIMEOUT = 4_000;
const ATTEMPTS = 3;

/**
 * TETR.IO occasionally accepts a request and never answers it.
 * Each attempt is aborted after `REQUEST_TIMEOUT` and retried.
 */
const request = async (url: string, init: RequestInit) => {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (!controller.signal.aborted || attempt >= ATTEMPTS) {
        if (controller.signal.aborted)
          throw new Error(
            `no response after ${ATTEMPTS} attempts of ${REQUEST_TIMEOUT}ms`
          );
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }
};

export const core = (defaults: APIDefaults) => {
  cleanup().catch(() => null);

  return {
    get: async <T = any>({
      token,
      uri,
      headers = {},
      json = false
    }: {
      token?: string | null;
      uri: string;
      headers?: Record<string, string>;
      json?: boolean;
    }): Promise<Res<T>> => {
      await cleanup();
      let res: Response;
      try {
        res = await request(
          `${defaults.endpoint ?? "https://tetr.io/api/"}${uri}`,
          {
            headers: {
              Accept: json
                ? "application/json"
                : "application/vnd.osk.theorypack",
              "User-Agent": defaults.userAgent,
              cookie: `${defaults.turnstile ? "cf_clearance=" + defaults.turnstile : ""}`,
              Authorization:
                token === null
                  ? undefined
                  : `Bearer ${token || defaults.token}`,
              ...headers
            } as any
          }
        );
      } catch (err: any) {
        throw new Error(`Fetch failed on GET to ${uri}: ${err.message || err}`);
      }

      const copy = res.clone();
      try {
        return json
          ? ((await res.json()) as Res<T>)
          : pack.unpack(Buffer.from(await res.arrayBuffer()));
      } catch {
        if (res.status === 429)
          throw new Error(`Rate limit (429) on GET to ${uri}`);
        else {
          const now = Date.now();
          const text = await copy.text();
          await saveErrorPage(now, text);
          if (copy.status === 404) throw new Error(`404 on GET to ${uri}`);

          if (text.includes("<title>Server error</title>"))
            throw new Error(
              `The TETR.IO Servers are currently unavailable. Check https://status.osk.sh for updates. You can view more information at ${path.join(
                os.homedir(),
                ".trianglejs",
                "errors",
                `${now}.html`
              )}`
            );
          if (text.includes("<title>Maintenance</title>"))
            throw new Error(
              `The TETR.IO Servers are under maintanence. Check https://status.osk.sh for updates. You can view more information at ${path.join(
                os.homedir(),
                ".trianglejs",
                "errors",
                `${now}.html`
              )}`
            );
          else
            throw new Error(
              `An error occured. This was likely because it the request was blocked by Cloudflare Turnstile on GET to ${uri}. Try passing in a turnstile token. View the error at ${path.join(
                os.homedir(),
                ".trianglejs",
                "errors",
                `${now}.html`
              )}`
            );
        }
      }
    },

    post: async <T = any>({
      token,
      uri,
      body,
      headers = {},
      json = false
    }: {
      token?: string | null;
      uri: string;
      body: Record<string, any>;
      headers?: Record<string, string>;
      json?: boolean;
    }): Promise<Res<T>> => {
      await cleanup();
      let res: Response;
      try {
        res = await request(
          `${defaults.endpoint ?? "https://tetr.io/api/"}${uri}`,
          {
            method: "POST",
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-ignore mismatched buffer type (this may throw ts error depending on your config, leave as ts-ignore)
            body: json ? JSON.stringify(body) : pack.pack(body),
            headers: {
              Accept: json
                ? "application/json"
                : "application/vnd.osk.theorypack",
              "User-Agent": defaults.userAgent,
              cookie: `${defaults.turnstile ? "cf_clearance=" + defaults.turnstile : ""}`,
              "Content-Type": json
                ? "application/json"
                : "application/vnd.osk.theorypack",

              Authorization:
                token === null
                  ? undefined
                  : `Bearer ${token || defaults.token}`,
              ...headers
            } as any
          }
        );
      } catch (err: any) {
        throw new Error(
          `Fetch failed on POST to ${uri}: ${err.message || err}`
        );
      }

      const copy = res.clone();
      try {
        return json
          ? ((await res.json()) as Res<T>)
          : pack.unpack(Buffer.from(await res.arrayBuffer()));
      } catch {
        if (res.status === 429)
          throw new Error(`Rate limit (429) on GET to ${uri}`);
        else {
          const now = Date.now();
          const text = await copy.text();
          await saveErrorPage(now, text);
          console.log(text);
          if (copy.status === 404) throw new Error(`404 on POST to ${uri}`);
          if (text.includes("<title>Maintenance</title>"))
            throw new Error(
              `The TETR.IO Servers are under maintanence. Check https://status.osk.sh for updates. You can view more information at ${path.join(
                os.homedir(),
                ".trianglejs",
                "errors",
                `${now}.html`
              )}`
            );
          else
            throw new Error(
              `An error occured. This was likely because the request was blocked by Cloudflare Turnstile on GET to ${uri}. Try passing in a turnstile token. View the error at ${path.join(
                os.homedir(),
                ".trianglejs",
                "errors",
                `${now}.html`
              )}`
            );
        }
      }
    }
  };
};

export type Get = ReturnType<typeof core>["get"];
export type Post = ReturnType<typeof core>["post"];
