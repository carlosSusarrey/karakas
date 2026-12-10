import { computePlacements } from "./placements";
import type { PendingNewDeck } from "./reducer";
import type { DeckKind, EditGameRequest, EditGameSeat } from "../types/api";

/** A seat on the edit screen: who sat there, what they played, how they finished. */
export type EditSeat = {
  /** Stable key for UI lists */
  key: string;
  /** Set for players already saved in the game */
  gamePlayerId?: string;
  name: string;
  userId?: string;
  playgroupPlayerId?: string;
  /** Set for one-off guests (no account, no playgroup player) */
  guestName?: string;
  deck?: { kind: DeckKind; id: string };
  pendingNewDeck?: PendingNewDeck;
  commanderUsed1?: string;
  commanderUsed2?: string;
  bracketUsed?: number;
  eliminatedTurn: number | null;
};

/** The subset of a saved GamePlayer (as the game APIs return it) an edit starts from. */
export type SavedGamePlayer = {
  id: string;
  userId: string | null;
  playgroupPlayerId: string | null;
  guestName: string | null;
  deckId?: string | null;
  playgroupPlayerDeckId?: string | null;
  commanderUsed1: string | null;
  commanderUsed2: string | null;
  bracketUsed: number | null;
  isWinner: boolean;
  placement: number | null;
  eliminatedTurn: number | null;
  user?: { username: string } | null;
  playgroupPlayer?: { name: string } | null;
};

export function savedPlayerName(p: SavedGamePlayer): string {
  return p.user?.username ?? p.playgroupPlayer?.name ?? p.guestName ?? "Unknown";
}

/** Edit seats from a saved game, plus its current winner / draw. */
export function seatsFromGame(players: SavedGamePlayer[]): {
  seats: EditSeat[];
  winnerKey: string | null;
  isDraw: boolean;
} {
  const seats = players.map((p) => ({
    key: p.id,
    gamePlayerId: p.id,
    name: savedPlayerName(p),
    userId: p.userId ?? undefined,
    playgroupPlayerId: p.playgroupPlayerId ?? undefined,
    guestName: !p.userId && !p.playgroupPlayerId ? p.guestName ?? "Guest" : undefined,
    deck: p.deckId
      ? { kind: "deck" as const, id: p.deckId }
      : p.playgroupPlayerDeckId
        ? { kind: "playgroupPlayerDeck" as const, id: p.playgroupPlayerDeckId }
        : undefined,
    commanderUsed1: p.commanderUsed1 ?? undefined,
    commanderUsed2: p.commanderUsed2 ?? undefined,
    bracketUsed: p.bracketUsed ?? undefined,
    // The winner never has an elimination turn
    eliminatedTurn: p.isWinner ? null : p.eliminatedTurn,
  }));
  const winner = players.find((p) => p.isWinner);
  const isDraw = !winner && players.length > 0 && players.every((p) => p.placement === 1);
  return { seats, winnerKey: winner?.id ?? null, isDraw };
}

/** Placements the edit would save, by seat key. */
export function previewPlacements(
  seats: EditSeat[],
  { winnerKey, isDraw }: { winnerKey: string | null; isDraw: boolean },
): Map<string, { placement: number; isWinner: boolean; isFirstOut: boolean }> {
  const winnerSeat = isDraw ? null : seats.findIndex((s) => s.key === winnerKey);
  const results = computePlacements(
    seats.map((s, i) => ({ seat: i, eliminatedTurn: i === winnerSeat ? null : s.eliminatedTurn })),
    { winnerSeat: winnerSeat === -1 ? null : winnerSeat, isDraw },
  );
  return new Map(results.map((r) => [seats[r.seat].key, r]));
}

/** The PUT /api/v1/games/:id body for an edit. Seat = position in the list. */
export function buildEditGameRequest(
  seats: EditSeat[],
  opts: {
    winnerKey: string | null;
    isDraw: boolean;
    totalTurns: number | null;
    notes?: string | null;
    playedAt?: string;
  },
): EditGameRequest {
  const winnerIndex = opts.isDraw ? -1 : seats.findIndex((s) => s.key === opts.winnerKey);
  return {
    totalTurns: opts.totalTurns,
    notes: opts.notes,
    playedAt: opts.playedAt,
    isDraw: opts.isDraw,
    winnerSeat: winnerIndex >= 0 ? winnerIndex : null,
    seats: seats.map((s, i): EditGameSeat => {
      const isGuest = !s.userId && !s.playgroupPlayerId;
      return {
        seat: i,
        gamePlayerId: s.gamePlayerId,
        userId: s.userId,
        playgroupPlayerId: s.playgroupPlayerId,
        guestName: isGuest ? s.name.trim() || "Guest" : undefined,
        // A new deck replaces the seat's deck; one-off guests can't own decks.
        deck: s.pendingNewDeck && !isGuest ? undefined : s.deck,
        pendingNewDeck: isGuest ? undefined : s.pendingNewDeck,
        commanderUsed1: s.commanderUsed1 || undefined,
        commanderUsed2: s.commanderUsed2 || undefined,
        bracketUsed: s.bracketUsed ?? undefined,
        eliminatedTurn: i === winnerIndex ? null : s.eliminatedTurn,
      };
    }),
  };
}
