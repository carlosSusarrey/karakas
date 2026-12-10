import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/api-auth";
import type { EditGameRequest, EditGameResponse } from "@karakas/shared";
import { canEditGame } from "@/lib/game-permissions";
import { SaveGameError, replaceGameSeats, validateSeats } from "@/lib/save-game";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  const { id } = await params;

  const game = await db.game.findUnique({
    where: { id },
    include: {
      players: {
        include: {
          user: { select: { id: true, username: true, avatarUrl: true } },
          playgroupPlayer: { select: { id: true, name: true } },
          deck: { select: { id: true, name: true, format: true, commander1: true, commander2: true, bracket: true } },
          playgroupPlayerDeck: { select: { id: true, name: true, format: true, commander1: true, commander2: true, bracket: true } },
        },
      },
      powerPlays: { orderBy: { turn: "asc" } },
      playgroup: { select: { id: true, name: true } },
      createdBy: { select: { id: true, username: true } },
    },
  });

  if (!game) {
    return NextResponse.json({ error: "Game not found" }, { status: 404 });
  }

  return NextResponse.json({ game, canEdit: await canEditGame(game, userId) });
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  const { id } = await params;
  const body = await request.json();

  const game = await db.game.findUnique({
    where: { id },
    include: { players: { select: { userId: true } } },
  });
  if (!game) {
    return NextResponse.json({ error: "Game not found" }, { status: 404 });
  }
  if (!(await canEditGame(game, userId))) {
    return NextResponse.json({ error: "Not allowed to edit this game" }, { status: 403 });
  }

  const updated = await db.game.update({
    where: { id },
    data: {
      ...(body.totalTurns !== undefined ? { totalTurns: body.totalTurns } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.format ? { format: body.format } : {}),
    },
  });

  return NextResponse.json({ game: updated });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  const { id } = await params;

  const game = await db.game.findUnique({
    where: { id },
    include: { players: { select: { userId: true } } },
  });
  if (!game) {
    return NextResponse.json({ error: "Game not found" }, { status: 404 });
  }

  if (!(await canEditGame(game, userId))) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  await db.game.delete({ where: { id } });
  return NextResponse.json({ success: true });
}

/**
 * Replace a finished game's players, decks and results in one transaction.
 * Seats with a gamePlayerId keep that player row (and its power plays).
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await requireAuth(request);
  if (userId instanceof NextResponse) return userId;

  const { id } = await params;
  let body: EditGameRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const game = await db.game.findUnique({
    where: { id },
    include: { players: { select: { id: true, userId: true } } },
  });
  if (!game) {
    return NextResponse.json({ error: "Game not found" }, { status: 404 });
  }
  if (!(await canEditGame(game, userId))) {
    return NextResponse.json({ error: "Not allowed to edit this game" }, { status: 403 });
  }

  const input = {
    format: game.format,
    playgroupId: game.playgroupId,
    seats: body.seats,
    isDraw: body.isDraw ?? false,
    winnerSeat: body.winnerSeat ?? null,
  };
  if (body.totalTurns != null && (!Number.isInteger(body.totalTurns) || body.totalTurns < 0)) {
    return NextResponse.json({ error: "Total turns must be 0 or greater" }, { status: 400 });
  }
  if (body.playedAt && Number.isNaN(new Date(body.playedAt).getTime())) {
    return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }

  try {
    // The editor already passed canEditGame; players already in the game stay allowed.
    const knownUserIds = [userId, ...game.players.map((p) => p.userId).filter((u): u is string => !!u)];
    const resolved = await validateSeats(input, { requesterId: userId, knownUserIds });

    const result = await db.$transaction(async (tx) => {
      const seats = await replaceGameSeats(tx, game, input, resolved);
      await tx.game.update({
        where: { id },
        data: {
          totalTurns: body.totalTurns ?? null,
          ...(body.notes !== undefined ? { notes: body.notes?.trim() || null } : {}),
          ...(body.playedAt ? { playedAt: new Date(body.playedAt) } : {}),
        },
      });
      return { game: { id, players: seats.players }, createdDecks: seats.createdDecks };
    });

    return NextResponse.json(result satisfies EditGameResponse);
  } catch (error) {
    if (error instanceof SaveGameError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Failed to edit game:", error);
    return NextResponse.json({ error: "Failed to save game" }, { status: 500 });
  }
}
