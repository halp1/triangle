import type { Events, VersusReplay } from "../../types";

export interface RoomSnapshot {
  data: Events.in.Room["room.update"];
  chats: Events.in.Room["room.chat"][];
  gameStartedAgo: number | null;
  replay: VersusReplay | null;
}

export interface SpectateData {
  match: {
    /** First to */
    ft: number;
    /** Win by */
    wb: number;
    /** Golden point */
    gp: number;
  };
  players: {
    userID: string;
    username: string;
    wins: number;
    active: boolean;
    naturalorder: number;
  }[];
}
