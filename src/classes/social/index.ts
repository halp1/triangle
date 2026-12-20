import { deepCopy } from "../../engine";
import { Events, type Social as SocialTypes } from "../../types";
import { APITypes, Hook } from "../../utils";

import { Relationship } from "./relationship";

import type { Client } from "../client";

import type { SocialSnapshot } from "./types";

import chalk from "chalk";
// import chalk from "chalk";
import _ from "lodash";

interface SocialInitData {
  online: number;
  notifications: SocialTypes.Notification[];
  friends: ReturnType<typeof processRelationship>[];
  other: ReturnType<typeof processRelationship>[];
  blocked: SocialTypes.Blocked[];
}

const processRelationship = (r: SocialTypes.Relationship, selfID: string) => ({
  ...r,
  user: {
    id: r.from._id === selfID ? r.to._id : r.from._id,
    username: r.from._id === selfID ? r.to.username : r.from.username,
    avatar:
      r.from._id === selfID ? r.to.avatar_revision : r.from.avatar_revision
  }
});

export class Social {
  #client: Client;
  #hook: Hook<Events.in.all>;

  /** The current number of people online */
  online: number;
  /** List of the client's friends */
  friends: Relationship[];
  /** List of "pending" relationships (shows in `other` tab on TETR.IO) */
  other: Relationship[];
  /** people you block */
  blocked: SocialTypes.Blocked[];
  /** Notifications */
  notifications: SocialTypes.Notification[];
  /** Social config */
  config: SocialTypes.Config;

  static defaultConfig: SocialTypes.Config = {
    suppressDMErrors: false,
    autoLoadDMs: true,
    autoProcessNotifications: true
  };

  /** @hideconstructor */
  private constructor(
    client: Client,
    config: Partial<SocialTypes.Config>,
    init: SocialInitData | SocialSnapshot
  ) {
    this.#client = client;
    this.#hook = client.hook();
    this.config = _.merge({}, Social.defaultConfig, config);

    this.#init();
    this.online = init.online;
    if ("config" in init) {
      this.friends = init.friends.map((snapshot) =>
        Relationship.fromSnapshot(snapshot, this, client)
      );
      this.other = init.others.map((snapshot) =>
        Relationship.fromSnapshot(snapshot, this, client)
      );
    } else {
      this.friends = init.friends.map(
        (r) =>
          new Relationship(
            {
              id: r.user.id,
              relationshipID: r._id,
              username: r.user.username,
              avatar: r.user.avatar ?? undefined
            },
            this,
            this.#client
          )
      );
      this.other = init.other.map(
        (r) =>
          new Relationship(
            {
              id: r.user.id,
              relationshipID: r._id,
              username: r.user.username,
              avatar: r.user.avatar ?? undefined
            },
            this,

            this.#client
          )
      );
    }
    this.blocked = init.blocked;
    this.notifications = init.notifications;
  }

  static create(
    client: Client,
    config: Partial<SocialTypes.Config>,
    initData: Events.in.Client["client.ready"]["social"]
  ) {
    const rel = initData.relationships.map((r) =>
      processRelationship(r, client.user.id)
    );
    const data: SocialInitData = {
      online: initData.total_online,
      notifications: initData.notifications,
      friends: rel.filter((r) => r.type === "friend"),
      other: rel.filter((r) => r.type === "pending"),

      blocked: rel
        .filter((r) => r.type === "block")
        .map((r) => ({
          id: r.user.id,
          username: r.user.username,
          avatar: r.user.avatar ?? undefined
        }))
    };

    return new Social(client, config, data);
  }

  get #api() {
    return this.#client.api;
  }

  #init() {
    if (this.config.autoProcessNotifications) {
      setTimeout(() => {
        this.notifications.forEach((n) => {
          if (!n.seen) {
            if (n.type === "friend") {
              const rel = processRelationship(
                n.data.relationship,
                this.#client.user.id
              );
              this.#client.emit("client.friended", {
                id: rel.user.id,
                name: rel.user.username,
                avatar: rel.user.avatar
              });
            }
          }
        });
        this.markNotificationsAsRead();
      }, 0);
    }

    this.#hook.on("social.online", (count) => {
      this.online = count;
    });

    this.#hook.on("social.notification", async (n) => {
      this.notifications.splice(0, 0, n);

      if (this.config.autoProcessNotifications) {
        if (n.type === "friend") {
          const rel = processRelationship(
            n.data.relationship,
            this.#client.user.id
          );
          this.#client.emit("client.friended", {
            id: rel.user.id,
            name: rel.user.username,
            avatar: rel.user.avatar
          });

          const user = this.get({ id: rel.user.id });

          if (!user) {
            this.other.push(
              new Relationship(
                {
                  id: rel.user.id,
                  username: rel.user.username,
                  avatar: rel.user.avatar ?? undefined,
                  relationshipID: ""
                },
                this,
                this.#client
              )
            );
          }
        }
        this.markNotificationsAsRead();
      }
    });

    this.#hook.on("unsafe__social.dm", this.#dmListener.bind(this));
  }

  async #dmListener(raw: Omit<SocialTypes.DM, "ts"> & { ts: string }) {
    const dm: SocialTypes.DM = { ...raw, ts: new Date(raw.ts) };

    let target = dm.data.user;

    if (dm.data.user === this.#client.user.id) {
      const userID = dm.stream
        .split(":")
        .filter((id) => id !== this.#client.user.id)[0];

      // failsafe
      if (!userID) return;

      target = userID;
    }

    let user = this.get({ id: target });
    if (user) {
      if (!user.dmsLoaded && this.config.autoLoadDMs)
        await user.loadDms().catch(() => {});
      else user.dms.push({ ...dm, ts: new Date(dm.ts) });
    } else {
      try {
        const u = await this.who(target);
        this.other.push(
          new Relationship(
            {
              id: u._id,
              username: u.username,
              avatar: u.avatar_revision,
              relationshipID: ""
            },
            this,
            this.#client
          )
        );

        user = this.get({ id: target })!;
        if (this.config.autoLoadDMs) await user.loadDms().catch(() => {});
      } catch {
        /* empty */
      }
    }

    if (!user) {
      console.warn(
        `${chalk.yellowBright("[Triangle.js]")}: Failed to load user data for ${target}. 'client.dm' event discareded.`
      );

      return;
    }

    // don't trigger client.dm for messages sent by the client itself
    if (dm.data.user === this.#client.user.id) return;

    this.#client.emit("client.dm", {
      relationship: user,
      raw: dm,
      content: dm.data.content,
      reply: (content: string) => this.dm(dm.data.user, content)
    });
  }

  /**
   * Marks all notifications as read
   * @example
   * client.social.markNotificationsAsRead();
   */
  markNotificationsAsRead() {
    this.#client.emit("social.notification.ack");
    this.notifications.forEach((n) => (n.seen = true));
  }

  /**
   * Get a user + social data from the list of users and pending friends (OTHER tab in TETR.IO)
   * @example
   * const user = await client.social.get('halp')
   * @example
   * const user = await client.social.get('646f633d276f42a80ba44304');
   * @example
   * const user = await client.social.get({ username: 'halp' });
   * @example
   * const user = await client.social.get({ id: '646f633d276f42a80ba44304 });
   * @example
   * // You can then use the object to read user data and interact with the user
   * await user.dm('wanna play?');
   * await user.invite();
   */
  get(target: string): Relationship | null;
  get(target: { id: string }): Relationship | null;
  get(target: { username: string }): Relationship | null;
  get(
    target: string | { id: string } | { username: string }
  ): Relationship | null {
    if (typeof target === "string")
      return (
        this.friends.find((r) => r.id === target || r.username === target) ||
        this.other.find((r) => r.id === target || r.username === target) ||
        null
      );
    else if ("id" in target)
      return (
        this.friends.find((r) => r.id === target.id) ||
        this.other.find((r) => r.id === target.id) ||
        null
      );
    else
      return (
        this.friends.find((r) => r.username === target.username) ||
        this.other.find((r) => r.username === target.username) ||
        null
      );
  }

  /**
   * Get the user id given a username
   */
  async resolve(username: string) {
    return await this.#api.users.resolve(username);
  }

  /** Get a users' information based on their userid or username
   * @example
   * const user = await client.social.who(await client.social.resolve('halp'));
   */
  who(id: string): Promise<APITypes.Users.User>;
  async who(id: string): Promise<APITypes.Users.User> {
    return this.#api.users.get({ id });
  }

  /**
   * Send a message to a specified user (based on id).
   * Returns `Promise<"you.fail" | "they.fail" | "you.ban" | "they.ban">` if `suppressDMErrors` is `true` and an error (`social.dm.fail`) is thrown.
   * @example
   * await client.social.dm(await client.social.resolve('halp'), 'what\'s up?');
   */
  async dm(
    userID: string,
    message: string
  ): Promise<
    | SocialTypes.DM
    | Events.in.all["social.dm.fail"]
    | Events.in.all["staff.spam"]
  > {
    if (userID === this.#client.user.id) {
      throw new Error("You can't DM yourself.");
    }

    try {
      const res = await this.#client.wrap(
        "social.dm",
        { recipient: userID, msg: message },
        "unsafe__social.dm",
        ["social.dm.fail", "staff.spam", "client.error"],
        (dm) =>
          dm.data.user === this.#client.user.id &&
          dm.stream.split(":").includes(userID)
      );

      return {
        ...res,
        ts: new Date(res.ts)
      };
    } catch (e) {
      if (this.config.suppressDMErrors)
        return (e as Error).cause as
          | Events.in.all["social.dm.fail"]
          | Events.in.all["staff.spam"];
      throw e;
    }
  }

  /**
   * Send a user a friend request
   * @example
   * await client.social.friend(await client.social.resolve('halp'));
   * @returns false if the user is already friended, true otherwise
   * @throws {Error} If an error occurs (such as the user has blocked the client, etc)
   */
  async friend(userID: string) {
    if (this.friends.find((r) => r.id === userID)) return false;
    await this.#api.social.friend(userID);
    const userData = await this.who(userID);
    this.friends.push(
      new Relationship(
        {
          id: userData._id,
          relationshipID: "",
          username: userData.username,
          avatar: userData.avatar_revision
        },
        this,
        this.#client
      )
    );

    return true;
  }

  /**
   * Unfriend a user. Note: unfriending a user will unblock them if they are blocked.
   * @example
   * await client.social.unfriend(await client.social.resolve('halp'));
   * @returns false if the user is not unfriended, true otherwise
   */
  async unfriend(userID: string) {
    if (!this.friends.find((r) => r.id === userID)) return false;
    await this.#api.social.unfriend(userID);
    this.friends = this.friends.filter((r) => r.id !== userID);

    return true;
  }

  /**
   * Block a user
   * @example
   * await client.social.block(await client.social.resolve('halp'));
   * @returns false if the user is already blocked, true otherwise
   */
  async block(userID: string) {
    if (this.blocked.find((r) => r.id === userID)) return false;
    await this.#api.social.block(userID);
    const userData = await this.who(userID);
    this.blocked.push({
      id: userData._id,
      username: userData.username,
      avatar: userData.avatar_revision
    });
    this.friends = this.friends.filter((r) => r.id !== userID);
    this.other = this.other.filter((r) => r.id !== userID);

    return true;
  }

  /**
   * Unblock a user. Note: unblocking a user will unfriend them if they are friended.
   * @example
   * await client.social.unblock(await client.social.resolve('halp'));
   * @returns false if the user is not blocked, true otherwise
   */
  async unblock(userID: string) {
    if (!this.blocked.find((r) => r.id === userID)) return false;
    await this.#api.social.unblock(userID);
    this.blocked = this.blocked.filter((r) => r.id !== userID);
    this.friends = this.friends.filter((r) => r.id !== userID);

    return true;
  }

  /**
   * Invite a user to your room.
   * Note: the TETR.IO api doesn't send a response for a successful invite.
   * Instead, Triangle.js waits 100 milliseconds for an error, and resolves/returns if there is no error.
   * @example
   * await client.social.invite(await client.social.resolve('halp'));
   */
  invite(userID: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onError = (e: string) => {
        clearTimeout(timeout);
        this.#hook.off("client.error", onError);
        reject(e);
      };
      const timeout = setTimeout(() => {
        this.#hook.off("client.error", onError);
        resolve();
      }, 100);
      this.#hook.on("client.error", onError);

      this.#client.emit("social.invite", userID);
    });
  }

  /**
   * Set the client's status
   * @example
   * client.social.status('online', 'lobby:X-QP');
   */
  // eslint-disable-next-line @typescript-eslint/no-wrapper-object-types
  status(status: SocialTypes.Status, detail: SocialTypes.Detail | String = "") {
    this.#client.emit("social.presence", { status, detail });
  }

  /**
   * @internal
   */
  destroy() {
    this.#hook.destroy();

    this.friends = [];
    this.other = [];
    this.blocked = [];
    this.notifications = [];
  }

  /**
   * For internal use only. See `client.snapshot()`
   */
  snapshot(): SocialSnapshot {
    return {
      online: this.online,
      friends: this.friends.map((r) => r.snapshot()),
      others: this.other.map((r) => r.snapshot()),
      blocked: this.blocked.map((r) => deepCopy(r)),
      config: deepCopy(this.config),
      notifications: deepCopy(this.notifications)
    };
  }

  /**
   * For internal use only. See `Client.fromSnapshot()`
   */
  static fromSnapshot(snapshot: SocialSnapshot, client: Client) {
    return new Social(client, snapshot.config, snapshot);
  }
}

export * from "./relationship";
export * from "./types";
