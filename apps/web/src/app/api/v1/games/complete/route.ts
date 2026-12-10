import { NextRequest, NextResponse } from "next/server";
import type { CompleteGameRequest, CompleteGameResponse } from "@karakas/shared";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/api-auth";
import { SaveGameError, createSeatDecks, seatRows, validateSeats } from "@/lib/save-game";

/**
 * Save a finished game in one request: creates any decks registered during
 * setup, the game, its players (with placements) and power plays atomically.
 */
export async function POST(request: NextRequest) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  let body: CompleteGameRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const input = {
    format: body.format,
    playgroupId: body.playgroupId ?? null,
    seats: body.seats,
    isDraw: body.isDraw ?? false,
    winnerSeat: body.winnerSeat ?? null,
  };

  try {
    const resolved = await validateSeats(input, { requesterId: userId });

    const result = await db.$transaction(async (tx) => {
      const { seatDeck, createdDecks } = await createSeatDecks(tx, input);
      const rows = seatRows(input, resolved, seatDeck);

      const game = await tx.game.create({
        data: {
          createdById: userId,
          playgroupId: input.playgroupId,
          format: input.format,
          totalTurns: body.totalTurns ?? null,
          ...(body.playedAt ? { playedAt: new Date(body.playedAt) } : {}),
        },
      });

      const players: { id: string; seat: number; userId: string | null }[] = [];
      for (const s of input.seats) {
        const gp = await tx.gamePlayer.create({ data: { ...rows.get(s.seat)!, gameId: game.id } });
        players.push({ id: gp.id, seat: s.seat, userId: gp.userId });
      }

      const bySeat = new Map(players.map((p) => [p.seat, p]));
      for (const pp of body.powerPlays ?? []) {
        const player = bySeat.get(pp.seat);
        if (!player || !pp.type || !pp.description) continue;
        await tx.powerPlay.create({
          data: {
            gameId: game.id,
            gamePlayerId: player.id,
            userId: player.userId,
            turn: pp.turn,
            type: pp.type,
            description: pp.description,
            cardName: pp.cardName ?? null,
          },
        });
      }

      return {
        game: { id: game.id, players: players.map(({ id, seat }) => ({ id, seat })) },
        createdDecks,
      };
    });

    return NextResponse.json(result satisfies CompleteGameResponse, { status: 201 });
  } catch (error) {
    if (error instanceof SaveGameError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Failed to complete game:", error);
    return NextResponse.json({ error: "Failed to save game" }, { status: 500 });
  }
}
