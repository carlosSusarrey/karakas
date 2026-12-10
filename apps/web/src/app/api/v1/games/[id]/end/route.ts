import { NextRequest, NextResponse } from "next/server";
import { computePlacements } from "@karakas/shared";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/api-auth";
import { canEditGame } from "@/lib/game-permissions";

/**
 * Set a game's winner (or a draw) and recompute placements.
 * Kept for older mobile builds; new clients use PUT /api/v1/games/:id.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  const { id } = await params;
  const { winnerId, isDraw = false, totalTurns } = await request.json();

  const game = await db.game.findUnique({
    where: { id },
    include: { players: true },
  });

  if (!game) {
    return NextResponse.json({ error: "Game not found" }, { status: 404 });
  }
  if (!(await canEditGame(game, userId))) {
    return NextResponse.json({ error: "Not allowed to edit this game" }, { status: 403 });
  }

  // winnerId may be a GamePlayer id or a user id. The winner always survives.
  const winnerSeat = isDraw
    ? null
    : (() => {
        const i = game.players.findIndex((p) => p.id === winnerId || (!!winnerId && p.userId === winnerId));
        return i >= 0 ? i : null;
      })();
  const placements = computePlacements(
    game.players.map((p, seat) => ({
      seat,
      eliminatedTurn: seat === winnerSeat ? null : p.eliminatedTurn,
    })),
    { winnerSeat, isDraw },
  );

  await db.$transaction([
    ...placements.map((r) =>
      db.gamePlayer.update({
        where: { id: game.players[r.seat].id },
        data: {
          placement: r.placement,
          isWinner: r.isWinner,
          isFirstOut: r.isFirstOut,
          ...(r.seat === winnerSeat ? { eliminatedTurn: null } : {}),
        },
      }),
    ),
    db.game.update({
      where: { id },
      data: { totalTurns: totalTurns ?? game.totalTurns },
    }),
  ]);

  const updatedGame = await db.game.findUnique({
    where: { id },
    include: {
      players: {
        include: {
          user: { select: { id: true, username: true } },
          playgroupPlayer: { select: { id: true, name: true } },
        },
      },
    },
  });

  return NextResponse.json({ game: updatedGame });
}
