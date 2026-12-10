import { db } from "@/lib/db";

type GameForPermissions = {
  createdById: string;
  playgroupId: string | null;
  players: { userId: string | null }[];
};

/** Creator or a registered player in the game: no lookup needed. */
export function canModifyGame(
  game: { createdById: string; players: { userId: string | null }[] },
  userId: string,
): boolean {
  return game.createdById === userId || game.players.some((p) => p.userId === userId);
}

/**
 * Who can edit or delete a game: its creator, any registered player in it, or
 * any member of its playgroup. The one rule used by every screen and route.
 */
export async function canEditGame(game: GameForPermissions, userId: string): Promise<boolean> {
  if (canModifyGame(game, userId)) return true;
  if (!game.playgroupId) return false;
  const membership = await db.playgroupMember.findUnique({
    where: { playgroupId_userId: { playgroupId: game.playgroupId, userId } },
    select: { id: true },
  });
  return !!membership;
}
