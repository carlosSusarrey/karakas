"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canEditGame } from "@/lib/game-permissions";

/** Refresh the pages that show a game after it was edited through the API. */
export async function revalidateGame(gameId: string): Promise<void> {
  const game = await db.game.findUnique({ where: { id: gameId }, select: { playgroupId: true } });
  revalidatePath(`/games/${gameId}`);
  revalidatePath("/games");
  if (game?.playgroupId) {
    revalidatePath(`/playgroups/${game.playgroupId}`);
    revalidatePath(`/playgroups/${game.playgroupId}/stats`);
  }
}

export async function deleteGame(
  gameId: string
): Promise<{ success: true } | { error: string }> {
  const user = await getCurrentUser();
  if (!user) {
    return { error: "Not authenticated" };
  }

  const game = await db.game.findUnique({
    where: { id: gameId },
    include: { players: { select: { userId: true } } },
  });

  if (!game) {
    return { error: "Game not found" };
  }

  // Creator, a registered player in the game, or any playgroup member
  if (!(await canEditGame({ ...game, players: game.players ?? [] }, user.id))) {
    return {
      error: game.playgroupId
        ? "Only playgroup members can delete this game"
        : "You can only delete games you created",
    };
  }

  const playgroupId = game.playgroupId;

  try {
    // Delete the game (cascade will delete players and power plays)
    await db.game.delete({
      where: { id: gameId },
    });

    revalidatePath("/games");
    if (playgroupId) {
      revalidatePath(`/playgroups/${playgroupId}`);
    }

    return { success: true };
  } catch (error) {
    console.error("Failed to delete game:", error);
    return { error: "Failed to delete game" };
  }
}
