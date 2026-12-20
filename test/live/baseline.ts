import { API } from "../../src/utils";

import type { LiveConfig } from "./env";
import type { Account } from "./pool";

export const liveApi = (config: LiveConfig, account: Account) =>
  new API({
    token: config.tokens[account],
    endpoint: `https://${config.host}/api/`
  });

/** Makes A and B mutual friends with no blocks, the state every social test starts and ends in */
export const restoreSocialBaseline = async (
  config: LiveConfig,
  ids: Record<Account, string>
) => {
  for (const [self, other] of [
    ["a", "b"],
    ["b", "a"]
  ] as const) {
    const seenByOther = await liveApi(config, other).users.get({
      id: ids[self]
    });
    if (!seenByOther.friendedYou)
      await liveApi(config, self).social.friend(ids[other]);
  }
};
