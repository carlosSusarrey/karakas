"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  buildEditGameRequest,
  hasBrackets,
  isCommanderFormat,
  previewPlacements,
  seatsFromGame,
  type EditGameResponse,
  type EditSeat,
  type PendingNewDeck,
  type SavedGamePlayer,
} from "@karakas/shared";
import { CardAutocomplete } from "@/components/card-autocomplete";
import {
  BADGE_TONES,
  DeckChooser,
  collectGroupDecks,
  type ApiDeck,
  type DeckSummary,
  type GroupDeck,
} from "@/components/game/deck-chooser";
import { BRACKET_DESCRIPTIONS, EDH_BRACKETS, type EdhBracket } from "@/types/mtg";
import { DeleteGameButton } from "../delete-game-button";
import { revalidateGame } from "./actions";

const PALETTE = ["#b91c1c", "#1d4ed8", "#15803d", "#7e22ce", "#b45309", "#0e7490"];
const ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"];

type Member = { user: { id: string; username: string; decks: ApiDeck[] } };
type GroupPlayer = {
  id: string;
  name: string;
  linkedUser: { id: string; username: string } | null;
  decks: ApiDeck[];
};

type GameForEdit = {
  id: string;
  format: string;
  playgroupId: string | null;
  totalTurns: number | null;
  notes: string | null;
  playedAt: string;
  players: SavedGamePlayer[];
};

/** "2026-12-09T21:30" in the viewer's time zone, for a datetime-local input. */
function toLocalInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const sameDeck = (a?: { kind: string; id: string }, b?: { kind: string; id: string }) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

export function EditGameForm({
  game,
  members,
  playgroupPlayers,
  usedDecks,
  focusSeat,
}: {
  game: GameForEdit;
  members: Member[];
  playgroupPlayers: GroupPlayer[];
  usedDecks: GroupDeck[];
  focusSeat: string | null;
}) {
  const router = useRouter();
  const initial = useMemo(() => seatsFromGame(game.players), [game.players]);
  const [seats, setSeats] = useState<EditSeat[]>(initial.seats);
  const [winnerKey, setWinnerKey] = useState<string | null>(initial.winnerKey);
  const [isDraw, setIsDraw] = useState(initial.isDraw);
  const [totalTurns, setTotalTurns] = useState(game.totalTurns?.toString() ?? "");
  const [notes, setNotes] = useState(game.notes ?? "");
  const initialPlayedAt = useMemo(() => toLocalInput(game.playedAt), [game.playedAt]);
  const [playedAt, setPlayedAt] = useState(initialPlayedAt);
  const [showDetails, setShowDetails] = useState(false);
  const [showAddPlayer, setShowAddPlayer] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groupDecks = useMemo(() => collectGroupDecks(members, playgroupPlayers), [members, playgroupPlayers]);
  const allDecks = useMemo(() => {
    const seen = new Set(groupDecks.map((d) => `${d.kind}:${d.id}`));
    return [...groupDecks, ...usedDecks.filter((d) => !seen.has(`${d.kind}:${d.id}`))];
  }, [groupDecks, usedDecks]);
  const findDeck = (ref?: { kind: string; id: string }) => allDecks.find((d) => sameDeck(d, ref));

  const ownDecksFor = (seat: EditSeat): GroupDeck[] => {
    const member = seat.userId ? members.find((m) => m.user.id === seat.userId) : undefined;
    const pp = seat.playgroupPlayerId ? playgroupPlayers.find((p) => p.id === seat.playgroupPlayerId) : undefined;
    return groupDecks.filter(
      (d) =>
        (d.kind === "deck" && member?.user.decks.some((x) => x.id === d.id)) ||
        (d.kind === "playgroupPlayerDeck" && pp?.decks.some((x) => x.id === d.id)),
    );
  };

  const placements = previewPlacements(seats, { winnerKey, isDraw });
  const hasResult = isDraw || seats.some((s) => s.key === winnerKey);

  const update = (key: string, patch: Partial<EditSeat>) =>
    setSeats((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));

  const selectDeck = (key: string, deck: GroupDeck | null) =>
    update(key, {
      deck: deck ? { kind: deck.kind, id: deck.id } : undefined,
      pendingNewDeck: undefined,
      commanderUsed1: deck?.commander1 ?? undefined,
      commanderUsed2: deck?.commander2 ?? undefined,
      bracketUsed: deck?.bracket ?? undefined,
    });

  const createDeck = (key: string, deck: PendingNewDeck) =>
    update(key, {
      deck: undefined,
      pendingNewDeck: deck,
      commanderUsed1: deck.commander1,
      commanderUsed2: deck.commander2,
      bracketUsed: deck.bracket,
    });

  const setWinner = (key: string) => {
    setIsDraw(false);
    setWinnerKey((prev) => (prev === key ? null : key));
    update(key, { eliminatedTurn: null });
  };

  // Everyone not seated yet, for adding a player or swapping one in
  const seatedUsers = new Set(seats.map((s) => s.userId).filter(Boolean));
  const seatedPlayers = new Set(seats.map((s) => s.playgroupPlayerId).filter(Boolean));
  const candidates = [
    ...members
      .filter((m) => !seatedUsers.has(m.user.id))
      .map((m) => ({ key: `m:${m.user.id}`, name: m.user.username, userId: m.user.id, playgroupPlayerId: undefined })),
    ...playgroupPlayers
      .filter((p) => !seatedPlayers.has(p.id) && !(p.linkedUser && seatedUsers.has(p.linkedUser.id)))
      // A linked player shows up once, as the member
      .filter((p) => !(p.linkedUser && members.some((m) => m.user.id === p.linkedUser!.id)))
      .map((p) => ({ key: `p:${p.id}`, name: p.linkedUser?.username ?? p.name, userId: p.linkedUser?.id, playgroupPlayerId: p.id })),
  ];

  const identityFor = (candidateKey: string): Partial<EditSeat> => {
    if (candidateKey === "guest") {
      return { userId: undefined, playgroupPlayerId: undefined, guestName: "Guest", name: "Guest", pendingNewDeck: undefined };
    }
    const c = candidates.find((x) => x.key === candidateKey)!;
    return { userId: c.userId, playgroupPlayerId: c.playgroupPlayerId, guestName: undefined, name: c.name };
  };

  const addSeat = (candidateKey: string) => {
    setSeats((prev) => [
      ...prev,
      { key: `new-${Date.now()}`, name: "Guest", eliminatedTurn: null, ...identityFor(candidateKey) } as EditSeat,
    ]);
    setShowAddPlayer(false);
  };

  const removeSeat = (key: string) => {
    setSeats((prev) => prev.filter((s) => s.key !== key));
    if (winnerKey === key) setWinnerKey(null);
  };

  const summaryFor = (seat: EditSeat): DeckSummary | null => {
    const commanders = [seat.commanderUsed1, seat.commanderUsed2].filter(Boolean).join(" + ");
    if (seat.pendingNewDeck) {
      return { title: seat.pendingNewDeck.name, subtitle: commanders, badge: { text: "New deck", tone: "amber" } };
    }
    if (seat.deck) {
      const deck = findDeck(seat.deck);
      const owned = ownDecksFor(seat).some((d) => sameDeck(d, seat.deck));
      const deckCommanders = [deck?.commander1, deck?.commander2].filter(Boolean).join(" + ");
      const overridden = !!commanders && !!deckCommanders && commanders !== deckCommanders;
      return {
        title: deck?.name ?? (commanders || "Selected deck"),
        subtitle: overridden ? `Played as ${commanders}` : commanders || deckCommanders,
        badge: deck && !owned ? { text: `Borrowed from ${deck.ownerName}`, tone: "blue" } : undefined,
      };
    }
    if (commanders) return { title: commanders, badge: { text: "Commander only, no deck", tone: "zinc" } };
    return null;
  };

  async function save() {
    setError(null);
    if (seats.length < 2) return setError("A game needs at least 2 players.");
    if (!hasResult) return setError("Pick a winner, or mark the game as a draw.");
    const turns = totalTurns.trim() === "" ? null : Number(totalTurns);
    if (turns !== null && (!Number.isInteger(turns) || turns < 0)) return setError("Turns must be a whole number.");

    setSaving(true);
    try {
      const body = buildEditGameRequest(seats, {
        winnerKey,
        isDraw,
        totalTurns: turns,
        notes: notes.trim() || null,
        playedAt: playedAt !== initialPlayedAt && playedAt ? new Date(playedAt).toISOString() : undefined,
      });
      const res = await fetch(`/api/v1/games/${game.id}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as (EditGameResponse & { error?: string }) | null;
      if (!res.ok) throw new Error(data?.error ?? `Save failed (${res.status})`);
      await revalidateGame(game.id);
      router.push(`/games/${game.id}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <section>
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-lg font-semibold">Players ({seats.length})</h2>
          <label className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isDraw}
              onChange={(e) => {
                setIsDraw(e.target.checked);
                if (e.target.checked) setWinnerKey(null);
              }}
              className="w-4 h-4 rounded border-zinc-600 bg-zinc-800 text-amber-500 focus:ring-amber-500"
            />
            Draw
          </label>
        </div>
        <p className="text-xs text-zinc-500 mb-3">
          Tap the crown to set the winner. Places follow from who was knocked out, and when.
        </p>

        <div className="space-y-2">
          {seats.map((seat, i) => (
            <SeatCard
              key={seat.key}
              seat={seat}
              color={PALETTE[i % PALETTE.length]}
              format={game.format}
              place={placements.get(seat.key)?.placement ?? null}
              isWinner={!isDraw && winnerKey === seat.key}
              canRemove={seats.length > 2}
              autoFocus={focusSeat === seat.key}
              summary={summaryFor(seat)}
              ownDecks={ownDecksFor(seat)}
              groupDecks={groupDecks}
              deckCommanders={findDeck(seat.deck)}
              swapOptions={candidates}
              onSwap={(k) => update(seat.key, identityFor(k))}
              onName={(name) => update(seat.key, { name })}
              onWinner={() => setWinner(seat.key)}
              onOutTurn={(t) => update(seat.key, { eliminatedTurn: t })}
              onSelectDeck={(d) => selectDeck(seat.key, d)}
              onCreateDeck={(d) => createDeck(seat.key, d)}
              onCommanders={(patch) => update(seat.key, patch)}
              onRemove={() => removeSeat(seat.key)}
            />
          ))}
        </div>

        {showAddPlayer ? (
          <div className="mt-3 bg-zinc-900 border border-zinc-800 rounded-lg p-4">
            <h3 className="text-sm font-semibold text-zinc-400 mb-2">Add a player who was there</h3>
            <div className="divide-y divide-zinc-800">
              {candidates.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => addSeat(c.key)}
                  className="block w-full text-left py-2 text-zinc-100 hover:text-amber-400"
                >
                  {c.name}
                </button>
              ))}
              <button
                type="button"
                onClick={() => addSeat("guest")}
                className="block w-full text-left py-2 text-zinc-100 hover:text-amber-400"
              >
                + Guest player
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowAddPlayer(false)}
              className="mt-2 text-sm text-zinc-400 hover:text-zinc-100"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowAddPlayer(true)}
            className="mt-3 w-full py-3 rounded-lg border border-dashed border-zinc-700 text-amber-500 font-semibold hover:bg-zinc-900"
          >
            + Add Player
          </button>
        )}
      </section>

      <section className="bg-zinc-900 border border-zinc-800 rounded-xl">
        <button
          type="button"
          onClick={() => setShowDetails(!showDetails)}
          className="w-full flex items-center justify-between px-4 py-3 text-left"
          aria-expanded={showDetails}
        >
          <span className="font-semibold">Details</span>
          <span className="text-sm text-zinc-400">
            {[totalTurns && `${totalTurns} ${totalTurns === "1" ? "turn" : "turns"}`, notes && "notes"].filter(Boolean).join(" · ") || "Turns, date, notes"}
            <span className="ml-2">{showDetails ? "▲" : "▼"}</span>
          </span>
        </button>
        {showDetails && (
          <div className="px-4 pb-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="edit-turns" className="block text-sm text-zinc-400 mb-1">
                Total turns
              </label>
              <input
                id="edit-turns"
                type="number"
                inputMode="numeric"
                min="0"
                value={totalTurns}
                onChange={(e) => setTotalTurns(e.target.value)}
                className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label htmlFor="edit-played" className="block text-sm text-zinc-400 mb-1">
                Played
              </label>
              <input
                id="edit-played"
                type="datetime-local"
                value={playedAt}
                onChange={(e) => setPlayedAt(e.target.value)}
                className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base text-zinc-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="edit-notes" className="block text-sm text-zinc-400 mb-1">
                Notes
              </label>
              <textarea
                id="edit-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                placeholder="Anything memorable?"
                className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base text-zinc-100 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>
          </div>
        )}
      </section>

      {error && (
        <div className="bg-red-900/30 border border-red-800 rounded-lg px-4 py-3 text-red-300 text-sm" role="alert">
          {error}
        </div>
      )}

      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="flex-1 py-3 rounded-xl bg-amber-500 text-zinc-950 font-bold text-lg disabled:opacity-50 hover:bg-amber-400 transition-colors"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
        <button
          type="button"
          onClick={() => router.push(`/games/${game.id}`)}
          className="px-4 py-3 text-zinc-400 hover:text-zinc-100"
        >
          Cancel
        </button>
      </div>

      <div className="pt-4 border-t border-zinc-800">
        <DeleteGameButton
          gameId={game.id}
          redirectTo={game.playgroupId ? `/playgroups/${game.playgroupId}` : "/games"}
        />
      </div>
    </div>
  );
}

function SeatCard({
  seat,
  color,
  format,
  place,
  isWinner,
  canRemove,
  autoFocus,
  summary,
  ownDecks,
  groupDecks,
  deckCommanders,
  swapOptions,
  onSwap,
  onName,
  onWinner,
  onOutTurn,
  onSelectDeck,
  onCreateDeck,
  onCommanders,
  onRemove,
}: {
  seat: EditSeat;
  color: string;
  format: string;
  place: number | null;
  isWinner: boolean;
  canRemove: boolean;
  autoFocus: boolean;
  summary: DeckSummary | null;
  ownDecks: GroupDeck[];
  groupDecks: GroupDeck[];
  deckCommanders: { commander1: string | null; commander2: string | null; bracket: number | null } | undefined;
  swapOptions: { key: string; name: string }[];
  onSwap: (candidateKey: string) => void;
  onName: (name: string) => void;
  onWinner: () => void;
  onOutTurn: (turn: number | null) => void;
  onSelectDeck: (d: GroupDeck | null) => void;
  onCreateDeck: (d: PendingNewDeck) => void;
  onCommanders: (patch: Partial<EditSeat>) => void;
  onRemove: () => void;
}) {
  const [picking, setPicking] = useState(autoFocus);
  const [overriding, setOverriding] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const isGuest = !seat.userId && !seat.playgroupPlayerId;
  const showCommanders = isCommanderFormat(format);

  useEffect(() => {
    if (autoFocus) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [autoFocus]);

  return (
    <div
      ref={ref}
      id={`seat-${seat.key}`}
      className={`bg-zinc-900 border rounded-xl p-4 ${isWinner ? "border-amber-500" : "border-zinc-800"}`}
    >
      <div className="flex items-center gap-3">
        <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: color }} />
        {isGuest ? (
          <input
            type="text"
            value={seat.name}
            onChange={(e) => onName(e.target.value)}
            aria-label="Guest name"
            className="flex-1 min-w-0 bg-transparent text-zinc-100 text-base font-semibold focus:outline-none focus:ring-1 focus:ring-amber-500 rounded px-1 py-0.5"
          />
        ) : (
          <span className="flex-1 min-w-0 text-zinc-100 font-semibold truncate">{seat.name}</span>
        )}
        {place !== null && (
          <span className={`text-xs font-mono ${isWinner ? "text-amber-400" : "text-zinc-500"}`}>
            {ORDINALS[place - 1] ?? `${place}th`}
          </span>
        )}
        <button
          type="button"
          onClick={onWinner}
          aria-pressed={isWinner}
          aria-label={isWinner ? `${seat.name} is the winner` : `Make ${seat.name} the winner`}
          className={`min-w-11 h-11 px-3 rounded-full border text-sm font-semibold transition-colors ${
            isWinner
              ? "bg-amber-500 border-amber-500 text-zinc-950"
              : "border-zinc-700 text-zinc-400 hover:border-amber-500 hover:text-amber-400"
          }`}
        >
          👑{isWinner ? " Winner" : ""}
        </button>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="w-8 h-8 rounded-full bg-zinc-800 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700 text-sm"
            aria-label={`Remove ${seat.name}`}
          >
            ✕
          </button>
        )}
      </div>

      {summary && !picking ? (
        <div className="mt-3 ml-6 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-amber-500 font-semibold truncate">{summary.title}</div>
            {summary.subtitle && summary.subtitle !== summary.title && (
              <div className="text-xs text-zinc-400 truncate">{summary.subtitle}</div>
            )}
            {summary.badge && (
              <div className={`text-xs italic ${BADGE_TONES[summary.badge.tone]}`}>{summary.badge.text}</div>
            )}
          </div>
          <button type="button" onClick={() => setPicking(true)} className="text-sm text-zinc-400 hover:text-zinc-100 py-2">
            Change deck
          </button>
        </div>
      ) : (
        <DeckChooser
          format={format}
          ownDecks={ownDecks}
          allGroupDecks={groupDecks}
          canCancel={!!summary}
          canCreate={!isGuest}
          onSelect={(d) => {
            onSelectDeck(d);
            setPicking(false);
          }}
          onCreate={(d) => {
            onCreateDeck(d);
            setPicking(false);
          }}
          onCancel={() => setPicking(false)}
        />
      )}

      {overriding && showCommanders && (
        <div className="mt-3 ml-6 grid gap-3 sm:grid-cols-2 bg-zinc-950/60 border border-zinc-800 rounded-lg p-3">
          <p className="sm:col-span-2 text-xs text-zinc-400">
            For when they used this deck but led with a different commander. The game still counts for the deck.
          </p>
          <div>
            <label htmlFor={`cmd1-${seat.key}`} className="block text-xs text-zinc-500 mb-1">
              Commander played
            </label>
            <CardAutocomplete
              id={`cmd1-${seat.key}`}
              name={`cmd1-${seat.key}`}
              value={seat.commanderUsed1 ?? ""}
              onChange={(v) => onCommanders({ commanderUsed1: v || undefined })}
              commanderOnly
            />
          </div>
          <div>
            <label htmlFor={`cmd2-${seat.key}`} className="block text-xs text-zinc-500 mb-1">
              Partner
            </label>
            <CardAutocomplete
              id={`cmd2-${seat.key}`}
              name={`cmd2-${seat.key}`}
              value={seat.commanderUsed2 ?? ""}
              onChange={(v) => onCommanders({ commanderUsed2: v || undefined })}
              commanderOnly
            />
          </div>
          {hasBrackets(format) && (
            <div>
              <label htmlFor={`br-${seat.key}`} className="block text-xs text-zinc-500 mb-1">
                Bracket
              </label>
              <select
                id={`br-${seat.key}`}
                value={seat.bracketUsed ?? ""}
                onChange={(e) => onCommanders({ bracketUsed: e.target.value ? Number(e.target.value) : undefined })}
                className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base sm:text-sm text-zinc-100"
              >
                <option value="">Not set</option>
                {EDH_BRACKETS.map((b) => (
                  <option key={b} value={b}>
                    {b} · {BRACKET_DESCRIPTIONS[b as EdhBracket]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="sm:col-span-2 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => setOverriding(false)}
              className="px-4 py-2 rounded-lg bg-zinc-700 text-zinc-100 text-sm font-semibold hover:bg-zinc-600"
            >
              Done
            </button>
            {deckCommanders && (
              <button
                type="button"
                onClick={() => {
                  onCommanders({
                    commanderUsed1: deckCommanders.commander1 ?? undefined,
                    commanderUsed2: deckCommanders.commander2 ?? undefined,
                    bracketUsed: deckCommanders.bracket ?? undefined,
                  });
                  setOverriding(false);
                }}
                className="text-sm text-zinc-400 hover:text-zinc-100 py-2"
              >
                Undo, use the deck&apos;s commander
              </button>
            )}
          </div>
        </div>
      )}

      <div className="mt-3 ml-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <label className="flex items-center gap-2 text-zinc-400">
          Out on turn
          <input
            type="number"
            inputMode="numeric"
            min="1"
            value={seat.eliminatedTurn ?? ""}
            disabled={isWinner}
            placeholder={isWinner ? "—" : "alive"}
            onChange={(e) => onOutTurn(e.target.value ? Math.max(1, Number(e.target.value)) : null)}
            className="w-20 bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-base text-zinc-100 disabled:opacity-40 focus:outline-none focus:border-amber-500"
          />
        </label>
        <label className="flex items-center gap-2 text-zinc-400">
          <span className="sr-only">Swap {seat.name} for another player</span>
          <select
            value=""
            onChange={(e) => e.target.value && onSwap(e.target.value)}
            className="bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-base sm:text-sm text-zinc-300"
          >
            <option value="">Wrong player?</option>
            {swapOptions.map((c) => (
              <option key={c.key} value={c.key}>
                Swap in {c.name}
              </option>
            ))}
            {!isGuest && <option value="guest">Swap in a guest</option>}
          </select>
        </label>
        {showCommanders && !overriding && (seat.deck || seat.pendingNewDeck) && (
          <button type="button" onClick={() => setOverriding(true)} className="text-zinc-400 hover:text-zinc-100">
            Played a different commander?
          </button>
        )}
      </div>
    </div>
  );
}
