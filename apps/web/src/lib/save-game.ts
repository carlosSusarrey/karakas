import { computePlacements } from "@karakas/shared";
import type { CompleteGameResponse, CompleteGameSeat, DeckKind, EditGameSeat } from "@karakas/shared";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";

type Tx = Prisma.TransactionClient;
type DeckRef = { kind: DeckKind; id: string };
type DeckInfo = { commander1: string | null; commander2: string | null; bracket: number | null };

export class SaveGameError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type SeatsInput = {
  format: string;
  playgroupId: string | null;
  seats: CompleteGameSeat[];
  isDraw: boolean;
  winnerSeat: number | null;
};

/** Deck lookups made while validating, reused when writing. */
export type ResolvedDecks = {
  decks: Map<string, DeckInfo>;
  guestDecks: Map<string, DeckInfo>;
};

/**
 * Check seats, players and deck references. Throws SaveGameError on bad input.
 * `requesterId` must be allowed to save the game; `knownUserIds` are users
 * already in the game being edited (they may have since left the playgroup).
 */
export async function validateSeats(
  input: SeatsInput,
  { requesterId, knownUserIds = [] }: { requesterId: string; knownUserIds?: string[] },
): Promise<ResolvedDecks> {
  const { format, playgroupId, seats, isDraw, winnerSeat } = input;

  if (!format || !Array.isArray(seats) || seats.length < 2) {
    throw new SaveGameError("Format and at least 2 players are required.");
  }
  if (new Set(seats.map((s) => s.seat)).size !== seats.length) {
    throw new SaveGameError("Seat numbers must be unique.");
  }
  if (!isDraw && winnerSeat !== null && !seats.some((s) => s.seat === winnerSeat)) {
    throw new SaveGameError("Winner must be one of the players.");
  }
  const seenUsers = new Set<string>();
  const seenPlayers = new Set<string>();
  for (const s of seats) {
    // A playgroup player linked to an account carries both ids.
    const registered = !!(s.userId || s.playgroupPlayerId);
    if (registered === !!s.guestName?.trim()) {
      throw new SaveGameError(`Seat ${s.seat} needs a registered player or a guest name, not both.`);
    }
    if (s.userId) {
      if (seenUsers.has(s.userId)) throw new SaveGameError("A player can only sit in one seat.");
      seenUsers.add(s.userId);
    }
    if (s.playgroupPlayerId) {
      if (seenPlayers.has(s.playgroupPlayerId)) throw new SaveGameError("A player can only sit in one seat.");
      seenPlayers.add(s.playgroupPlayerId);
    }
    if (s.deck && s.pendingNewDeck) {
      throw new SaveGameError(`Seat ${s.seat} cannot have both a deck and a new deck.`);
    }
    if (s.pendingNewDeck && !s.pendingNewDeck.commander1?.trim()) {
      throw new SaveGameError(`Seat ${s.seat}: a new deck needs a commander.`);
    }
    if (s.pendingNewDeck && s.guestName) {
      throw new SaveGameError(`Seat ${s.seat}: one-off guests cannot own decks.`);
    }
  }

  if (playgroupId) {
    const members = await db.playgroupMember.findMany({
      where: { playgroupId },
      select: { userId: true },
    });
    const allowed = new Set([...members.map((m) => m.userId), ...knownUserIds]);
    if (!allowed.has(requesterId)) {
      throw new SaveGameError("Not a member of this playgroup", 403);
    }
    for (const s of seats) {
      if (s.userId && !s.playgroupPlayerId && !allowed.has(s.userId)) {
        throw new SaveGameError(`Seat ${s.seat}: user is not a member of this playgroup.`);
      }
    }

    const guestIds = seats.map((s) => s.playgroupPlayerId).filter((id): id is string => !!id);
    if (guestIds.length > 0) {
      const guests = await db.playgroupPlayer.findMany({
        where: { id: { in: guestIds }, playgroupId },
        select: { id: true },
      });
      if (guests.length !== new Set(guestIds).size) {
        throw new SaveGameError("A player does not belong to this playgroup.");
      }
    }
  } else {
    for (const s of seats) {
      if (s.playgroupPlayerId) {
        throw new SaveGameError("Playgroup players require a playgroup.");
      }
      // Without a playgroup we only register new decks for the requester.
      if (s.pendingNewDeck && s.userId !== requesterId) {
        throw new SaveGameError(`Seat ${s.seat}: can only create decks for yourself outside a playgroup.`);
      }
    }
  }

  const deckIds = seats.filter((s) => s.deck?.kind === "deck").map((s) => s.deck!.id);
  const guestDeckIds = seats.filter((s) => s.deck?.kind === "playgroupPlayerDeck").map((s) => s.deck!.id);

  const [decks, guestDecks] = await Promise.all([
    deckIds.length > 0
      ? db.deck.findMany({
          where: { id: { in: deckIds } },
          select: { id: true, commander1: true, commander2: true, bracket: true },
        })
      : [],
    guestDeckIds.length > 0
      ? db.playgroupPlayerDeck.findMany({
          where: { id: { in: guestDeckIds } },
          select: {
            id: true,
            commander1: true,
            commander2: true,
            bracket: true,
            playgroupPlayer: { select: { playgroupId: true } },
          },
        })
      : [],
  ]);
  const resolved: ResolvedDecks = {
    decks: new Map(decks.map((d) => [d.id, d])),
    guestDecks: new Map(guestDecks.map((d) => [d.id, d])),
  };
  const guestDeckGroup = new Map(guestDecks.map((d) => [d.id, d.playgroupPlayer.playgroupId]));

  for (const s of seats) {
    if (!s.deck) continue;
    if (s.deck.kind === "deck" && !resolved.decks.has(s.deck.id)) {
      throw new SaveGameError(`Seat ${s.seat}: deck not found.`);
    }
    if (s.deck.kind === "playgroupPlayerDeck" && guestDeckGroup.get(s.deck.id) !== playgroupId) {
      throw new SaveGameError(`Seat ${s.seat}: deck not found in this playgroup.`);
    }
  }

  return resolved;
}

/** Create the decks registered during setup or editing. Returns each seat's deck. */
export async function createSeatDecks(
  tx: Tx,
  { format, playgroupId, seats }: Pick<SeatsInput, "format" | "playgroupId" | "seats">,
) {
  const createdDecks: CompleteGameResponse["createdDecks"] = [];
  const seatDeck = new Map<number, DeckRef>();

  for (const s of seats) {
    if (s.deck) {
      seatDeck.set(s.seat, s.deck);
      continue;
    }
    const nd = s.pendingNewDeck;
    if (!nd) continue;
    const data = {
      name: nd.name?.trim() || nd.commander1.trim(),
      format,
      commander1: nd.commander1.trim(),
      commander2: nd.commander2?.trim() || null,
      bracket: nd.bracket ?? null,
    };
    // Creating a deck for another registered user is allowed when both are
    // in the same playgroup: the deck is scoped to that playgroup.
    const ref: DeckRef = s.userId
      ? { kind: "deck", id: (await tx.deck.create({ data: { ...data, userId: s.userId, playgroupId } })).id }
      : {
          kind: "playgroupPlayerDeck",
          id: (await tx.playgroupPlayerDeck.create({ data: { ...data, playgroupPlayerId: s.playgroupPlayerId! } })).id,
        };
    seatDeck.set(s.seat, ref);
    createdDecks.push({ seat: s.seat, deck: ref });
  }

  return { seatDeck, createdDecks };
}

/** Commander snapshot for a seat, filled from its deck when the client sent none. */
function snapshot(s: CompleteGameSeat, resolved: ResolvedDecks) {
  const deck =
    s.deck?.kind === "deck"
      ? resolved.decks.get(s.deck.id)
      : s.deck
        ? resolved.guestDecks.get(s.deck.id)
        : undefined;
  return {
    commanderUsed1: s.commanderUsed1 ?? s.pendingNewDeck?.commander1 ?? deck?.commander1 ?? null,
    commanderUsed2: s.commanderUsed2 ?? s.pendingNewDeck?.commander2 ?? deck?.commander2 ?? null,
    bracketUsed: s.bracketUsed ?? s.pendingNewDeck?.bracket ?? deck?.bracket ?? null,
  };
}

/** Every GamePlayer column a seat sets, placements included. */
export function seatRows(input: SeatsInput, resolved: ResolvedDecks, seatDeck: Map<number, DeckRef>) {
  const placements = new Map(
    computePlacements(
      input.seats.map((s) => ({ seat: s.seat, eliminatedTurn: s.eliminatedTurn ?? null })),
      { winnerSeat: input.winnerSeat, isDraw: input.isDraw },
    ).map((p) => [p.seat, p]),
  );
  return new Map(
    input.seats.map((s) => {
      const deck = seatDeck.get(s.seat);
      const p = placements.get(s.seat)!;
      return [
        s.seat,
        {
          userId: s.userId ?? null,
          playgroupPlayerId: s.playgroupPlayerId ?? null,
          guestName: s.guestName?.trim() || null,
          deckId: deck?.kind === "deck" ? deck.id : null,
          playgroupPlayerDeckId: deck?.kind === "playgroupPlayerDeck" ? deck.id : null,
          ...snapshot(s, resolved),
          placement: p.placement,
          isWinner: p.isWinner,
          isFirstOut: p.isFirstOut,
          eliminatedTurn: s.eliminatedTurn ?? null,
        },
      ] as const;
    }),
  );
}

/**
 * Replace a finished game's seats in place: seats with a gamePlayerId update
 * that row (keeping its power plays), new seats are created, and rows left out
 * are deleted. Runs inside the caller's transaction.
 */
export async function replaceGameSeats(
  tx: Tx,
  game: { id: string; format: string; playgroupId: string | null; players: { id: string; userId: string | null }[] },
  input: Omit<SeatsInput, "seats"> & { seats: EditGameSeat[] },
  resolved: ResolvedDecks,
) {
  const existing = new Map(game.players.map((p) => [p.id, p]));
  for (const s of input.seats) {
    if (s.gamePlayerId && !existing.has(s.gamePlayerId)) {
      throw new SaveGameError(`Seat ${s.seat}: player is not part of this game.`);
    }
  }
  if (new Set(input.seats.map((s) => s.gamePlayerId).filter(Boolean)).size !== input.seats.filter((s) => s.gamePlayerId).length) {
    throw new SaveGameError("Each existing player can only fill one seat.");
  }

  const { seatDeck, createdDecks } = await createSeatDecks(tx, input);
  const rows = seatRows(input, resolved, seatDeck);

  const kept = new Set(input.seats.map((s) => s.gamePlayerId).filter((id): id is string => !!id));
  const removed = game.players.filter((p) => !kept.has(p.id)).map((p) => p.id);
  if (removed.length > 0) {
    await tx.gamePlayer.deleteMany({ where: { id: { in: removed } } });
  }

  // (gameId, userId) is unique: clear users on kept rows first so seats can swap players.
  const keptChangingUser = input.seats.filter(
    (s) => s.gamePlayerId && existing.get(s.gamePlayerId)!.userId !== (s.userId ?? null),
  );
  for (const s of keptChangingUser) {
    await tx.gamePlayer.update({ where: { id: s.gamePlayerId! }, data: { userId: null } });
  }

  const players: { id: string; seat: number }[] = [];
  for (const s of input.seats) {
    const data = rows.get(s.seat)!;
    if (s.gamePlayerId) {
      await tx.gamePlayer.update({ where: { id: s.gamePlayerId }, data });
      players.push({ id: s.gamePlayerId, seat: s.seat });
    } else {
      const gp = await tx.gamePlayer.create({ data: { ...data, gameId: game.id } });
      players.push({ id: gp.id, seat: s.seat });
    }
  }

  // Power plays follow their seat; keep their user in step with it.
  for (const s of keptChangingUser) {
    await tx.powerPlay.updateMany({
      where: { gamePlayerId: s.gamePlayerId! },
      data: { userId: s.userId ?? null },
    });
  }

  return { players, createdDecks };
}
