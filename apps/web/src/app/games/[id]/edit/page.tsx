import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canEditGame } from "@/lib/game-permissions";
import { Header } from "@/components/header";
import type { GroupDeck } from "@/components/game/deck-chooser";
import { EditGameForm } from "./edit-game-form";

const deckSelect = { id: true, name: true, format: true, commander1: true, commander2: true, bracket: true } as const;

export default async function EditGamePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ seat?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const { id } = await params;
  const { seat: focusSeat } = await searchParams;

  const game = await db.game.findUnique({
    where: { id },
    include: {
      playgroup: { select: { id: true, name: true } },
      players: {
        include: {
          deck: { select: deckSelect },
          playgroupPlayerDeck: { select: deckSelect },
          user: { select: { id: true, username: true } },
          playgroupPlayer: { select: { id: true, name: true } },
        },
        orderBy: { placement: "asc" },
      },
    },
  });

  if (!game) {
    redirect("/games");
  }

  if (!(await canEditGame(game, user.id))) {
    redirect(`/games/${id}`);
  }

  // Check if game is still in progress - redirect to play page
  const hasWinner = game.players.some((p) => p.isWinner);
  const allHavePlacements = game.players.every((p) => p.placement !== null);
  if (!hasWinner && !allHavePlacements) {
    redirect(`/games/${id}/play`);
  }

  // Who could sit at this table, and every deck they could have played
  const [members, playgroupPlayers] = game.playgroupId
    ? await Promise.all([
        db.playgroupMember.findMany({
          where: { playgroupId: game.playgroupId },
          select: {
            user: {
              select: { id: true, username: true, decks: { where: { isActive: true }, select: deckSelect } },
            },
          },
        }),
        db.playgroupPlayer.findMany({
          where: { playgroupId: game.playgroupId },
          select: {
            id: true,
            name: true,
            linkedUser: { select: { id: true, username: true } },
            decks: { where: { isActive: true }, select: deckSelect },
          },
        }),
      ])
    : [
        // Outside a playgroup, only your own decks are on offer
        [
          {
            user: {
              id: user.id,
              username: user.username,
              decks: await db.deck.findMany({ where: { userId: user.id, isActive: true }, select: deckSelect }),
            },
          },
        ],
        [],
      ];

  // Decks this game already used, even if archived since, so seats can name them
  const usedDecks: GroupDeck[] = [];
  for (const p of game.players) {
    const ownerName = p.user?.username ?? p.playgroupPlayer?.name ?? p.guestName ?? "";
    if (p.deck) usedDecks.push({ ...p.deck, kind: "deck", ownerName });
    else if (p.playgroupPlayerDeck) usedDecks.push({ ...p.playgroupPlayerDeck, kind: "playgroupPlayerDeck", ownerName });
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Header username={user.username} activeTab="games" />

      <main className="flex-1 px-5 py-8">
        <div className="max-w-2xl mx-auto">
          <div className="mb-6">
            <Link href={`/games/${id}`} className="text-zinc-400 hover:text-zinc-300 text-sm">
              ← Back to Game
            </Link>
          </div>

          <h1 className="text-3xl font-bold mb-1">Edit Game</h1>
          <p className="text-zinc-400 text-sm mb-6">
            {game.playgroup ? `${game.playgroup.name} · ` : ""}Fix who played, which deck they used, and who won.
          </p>

          <EditGameForm
            game={{
              id: game.id,
              format: game.format,
              playgroupId: game.playgroupId,
              totalTurns: game.totalTurns,
              notes: game.notes,
              playedAt: game.playedAt.toISOString(),
              players: game.players.map((p) => ({
                id: p.id,
                userId: p.userId,
                playgroupPlayerId: p.playgroupPlayerId,
                guestName: p.guestName,
                deckId: p.deckId,
                playgroupPlayerDeckId: p.playgroupPlayerDeckId,
                commanderUsed1: p.commanderUsed1,
                commanderUsed2: p.commanderUsed2,
                bracketUsed: p.bracketUsed,
                isWinner: p.isWinner,
                placement: p.placement,
                eliminatedTurn: p.eliminatedTurn,
                user: p.user,
                playgroupPlayer: p.playgroupPlayer,
              })),
            }}
            members={members}
            playgroupPlayers={playgroupPlayers}
            usedDecks={usedDecks}
            focusSeat={focusSeat ?? null}
          />
        </div>
      </main>
    </div>
  );
}
