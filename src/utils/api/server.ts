import { type APIDefaults } from ".";

import type { Get, Post } from "./core";

import chalk from "chalk";

export namespace Server {
  export interface Signature {
    version: string;
    countdown: boolean;
    novault: boolean;
    noceriad: boolean;
    norichpresence: boolean;
    noreplaydispute: boolean;
    supporter_specialthanks_goal: number;
    xp_multiplier: number;
    catalog: {
      supporter: {
        price: number;
        price_bulk: number;
        price_gift: number;
        price_gift_bulk: number;
        bulk_after: number;
        normal_price: number;
        normal_price_bulk: number;
        normal_price_gift: number;
        normal_price_gift_bulk: number;
        normal_bulk_after: number;
      };
      "zenith-tower-ost": {
        price: number;
        normal_price: number;
      };
    };
    league_mm_roundtime_min: number;
    league_mm_roundtime_max: number;
    league_additional_settings: Record<string, any>;
    league_season: {
      current: string;
      prev: string;
      next: string | null;
      next_at: string | null;
      ranked: boolean;
    };
    zenith_duoisfree: boolean;
    zenith_freemod: boolean;
    zenith_cpu_count: number;
    zenith_additional_settings: {
      TEMP_zenith_grace: string;
      messiness_timeout: number;
    };
    domain: string;
    ch_domain: string;
    mode: string;
    sentry_enabled: boolean;
    serverCycle: string;
    domain_hash: string;
    client: {
      commit: {
        id: string;
        time: number;
      };
      branch: string;
      build: {
        id: string;
        time: number;
      };
    };
  }

  export interface Environment {
    stats: {
      players: number;
      users: number;
      gamesplayed: number;
      gametime: number;
    };
    signature: Signature;
    vx: string;
  }
}

interface Spool {
  name: string;
  host: string;
  flag: string;
  location: string;
}

/** Max time (ms) to pick a spool */
const SPOOL_TIMEOUT = 10_000;
/** Time (ms) to wait for more spools after each response */
const SPOOL_SETTLE_TIME = 1500;
/** Stop waiting once this many spools without high load have responded */
const ENOUGH_SPOOLS = 3;

export const server = (get: Get, _: Post, options: APIDefaults) => {
  const getDespool = async (
    endpoint: string,
    index: string,
    signal: AbortSignal
  ) => {
    const req = await fetch(
      encodeURI(
        `https://${endpoint}/spool?${Date.now()}-${index}-${Math.floor(1e6 * Math.random())}`
      ),
      {
        method: "GET",
        signal,
        headers: {
          "User-Agent": options.userAgent
        }
      }
    );
    const res = new Uint8Array(await req.arrayBuffer());

    const parseSpoolData = (binary: Uint8Array) => {
      const version = binary[0];
      const flags = {
        online: binary[1] & 0b10000000,
        avoidDueToHighLoad: binary[1] & 0b01000000,
        recentlyRestarted: binary[1] & 0b00100000,
        backhaulDisrupted: binary[1] & 0b00010000,
        unused5: binary[1] & 0b00001000,
        unused6: binary[1] & 0b00000100,
        unused7: binary[1] & 0b00000010,
        unused8: binary[1] & 0b00000001
      } as const;
      const load = [0, 0, 0];
      const latency = binary[5] * 2;

      load[0] = (binary[2] / 0x100) * 4;
      load[1] = (binary[3] / 0x100) * 4;
      load[2] = (binary[4] / 0x100) * 4;

      return {
        version,
        flags,
        load,
        latency,
        str: `v${version} /${flags.avoidDueToHighLoad ? "Av" : ""}${flags.recentlyRestarted ? "Rr" : ""}${flags.backhaulDisrupted ? "Bd" : ""}/ ${load[0]}, ${load[1]}, ${load[2]}`
      };
    };

    return parseSpoolData(res);
  };

  /**
   * Picks a spool the way TETR.IO does: offline spools are skipped, and the rest are chosen at
   * random, weighted towards low ping and low load.
   */
  const findSpool = async (spools: Spool[]): Promise<Spool | null> => {
    const available: {
      spool: Spool;
      rtt: number;
      status: Awaited<ReturnType<typeof getDespool>>;
    }[] = [];
    const abort = new AbortController();

    await new Promise<void>((resolve) => {
      let responses = 0;
      const deadline = setTimeout(resolve, SPOOL_TIMEOUT);
      let settle: NodeJS.Timeout | undefined;
      abort.signal.addEventListener("abort", () => {
        clearTimeout(deadline);
        clearTimeout(settle);
      });

      spools.forEach(async (spool, index) => {
        const start = performance.now();
        try {
          const status = await getDespool(
            spool.host,
            index.toString(),
            abort.signal
          );
          if (abort.signal.aborted) return;
          if (status.flags.online) {
            const rtt = performance.now() - start + status.latency;
            available.push({ spool, rtt, status });
            clearTimeout(settle);
            settle = setTimeout(resolve, SPOOL_SETTLE_TIME);
          }
        } catch {
          /* unreachable spools are treated as offline */
        }
        const healthy = available.filter(
          ({ status }) => !status.flags.avoidDueToHighLoad
        );
        if (++responses === spools.length || healthy.length >= ENOUGH_SPOOLS)
          resolve();
      });
    });
    abort.abort();

    const fastest = Math.min(...available.map(({ rtt }) => rtt));
    const weights = available.map(({ rtt, status }) =>
      Math.ceil(
        ((status.flags.avoidDueToHighLoad ? 5 : 50) * (fastest / rtt) ** 3) /
          Math.max(1, 8 * status.load[0] - 3.8)
      )
    );
    let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
    return (
      available.find((_, i) => (roll -= weights[i]) < 0)?.spool ??
      available.at(-1)?.spool ??
      null
    );
  };

  return {
    environment: async (): Promise<Server.Environment> => {
      const result = await get<Server.Environment>({
        uri: "server/environment"
      });

      if (result.success === false) throw new Error(result.error.msg);
      return result;
    },
    spool: async (useSpools: boolean) => {
      const res = await get<{
        endpoint: string;
        spools: {
          token: string;
          spools: Spool[];
        } | null;
        fallback_available?: boolean;
      }>({
        uri: "server/ribbon"
      });

      if (res.success === false) {
        throw new Error(res.error.msg);
      }

      const endpoint = res.endpoint.replace("/ribbon/", "");
      const fallback = res.fallback_available ?? false;
      const root = { host: "tetr.io", endpoint, token: "", fallback };
      if (!useSpools || !res.spools?.spools.length) return root;

      const spool = await findSpool(res.spools.spools);
      if (!spool) {
        if (res.fallback_available === false)
          throw new Error("All spools are offline");
        console.log(
          `${chalk.yellow("[Triangle.js]")}: All spools are offline. Falling back to root TETR.IO host.`
        );
        return root;
      }
      return { host: spool.host, endpoint, token: res.spools.token, fallback };
    }
  };
};
