import { type APIDefaults } from ".";

import type { Get, Post } from "./core";

export namespace Rooms {
  export interface Room {
    id: string;
    name: string;
    name_safe: string;
    type: string;
    userLimit: number;
    userRankLimit: string;
    state: string;
    allowAnonymous: boolean;
    allowUnranked: boolean;
    players: number;
    count: number;
  }

  export interface Menu {
    quickplay: { total: number; playing: number };
    royale: { total: number; playing: number };
    roomcount: number;
  }
}

export const rooms = (get: Get, _: Post, __: APIDefaults) => {
  return {
    list: async () => {
      const res = await get<{ rooms: Rooms.Room[] }>({ uri: "rooms/" });

      if (res === null) return [];
      else {
        if (res.success) return res.rooms;
        else return [];
      }
    },
    /** Player counts shown on the main menu */
    menu: async () => {
      const res = await get<Rooms.Menu>({ uri: "rooms/menu" });

      if (res.success === false) throw new Error(res.error.msg);
      const { success: _, ...menu } = res;
      return menu;
    }
  };
};
