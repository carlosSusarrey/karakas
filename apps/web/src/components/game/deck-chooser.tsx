"use client";

import { useState } from "react";
import {
  FORMAT_LABELS,
  hasBrackets,
  isCommanderFormat,
  type DeckKind,
  type PendingNewDeck,
} from "@karakas/shared";
import { CardAutocomplete } from "@/components/card-autocomplete";
import { BRACKET_DESCRIPTIONS, EDH_BRACKETS, type EdhBracket } from "@/types/mtg";

export type ApiDeck = {
  id: string;
  name: string;
  format: string;
  commander1: string | null;
  commander2: string | null;
  bracket: number | null;
};

export type GroupDeck = ApiDeck & { kind: DeckKind; ownerName: string };

/** What a seat card shows for the deck */
export type DeckSummary = {
  title: string;
  subtitle?: string;
  badge?: { text: string; tone: "blue" | "amber" | "zinc" };
  imageUrls?: string[];
};

export const BADGE_TONES = {
  blue: "text-blue-400",
  amber: "text-amber-400",
  zinc: "text-zinc-400",
} as const;

/** Every deck of a playgroup's members and players, tagged with its kind and owner. */
export function collectGroupDecks(
  members: { user: { username: string; decks?: ApiDeck[] } }[],
  players: { name: string; linkedUser: { username: string } | null; decks: ApiDeck[] }[],
): GroupDeck[] {
  const decks: GroupDeck[] = [];
  for (const m of members) {
    for (const d of m.user.decks ?? []) decks.push({ ...d, kind: "deck", ownerName: m.user.username });
  }
  for (const pp of players) {
    for (const d of pp.decks) {
      decks.push({ ...d, kind: "playgroupPlayerDeck", ownerName: pp.linkedUser?.username ?? pp.name });
    }
  }
  return decks;
}

/**
 * Pick a seat's deck: the player's own decks, a borrowed group deck, a brand
 * new deck (registered when the game is saved), or no deck.
 */
export function DeckChooser({
  format,
  ownDecks,
  allGroupDecks,
  canCancel,
  canCreate,
  onSelect,
  onCreate,
  onCancel,
}: {
  format: string;
  ownDecks: GroupDeck[];
  allGroupDecks: GroupDeck[];
  canCancel: boolean;
  /** Registered players in commander formats can get a new deck */
  canCreate: boolean;
  onSelect: (deck: GroupDeck | null) => void;
  onCreate: (deck: PendingNewDeck) => void;
  onCancel: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const isOwn = (d: GroupDeck) => ownDecks.some((o) => o.id === d.id && o.kind === d.kind);
  const own = ownDecks.filter((d) => d.format === format);
  const others = allGroupDecks.filter((d) => d.format === format && !isOwn(d));
  const allowCreate = canCreate && isCommanderFormat(format);

  if (creating) {
    return <NewDeckForm format={format} onCreate={onCreate} onCancel={() => setCreating(false)} />;
  }

  return (
    <div className="mt-3 ml-6">
      {own.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {own.map((deck) => (
            <button
              key={`${deck.kind}:${deck.id}`}
              type="button"
              onClick={() => onSelect(deck)}
              className="bg-zinc-800 rounded px-2 py-1 max-w-[160px] text-left hover:bg-zinc-700 shrink-0"
            >
              <div className="text-zinc-100 text-sm font-semibold truncate">{deck.name}</div>
              {deck.commander1 && <div className="text-xs text-zinc-500 truncate">{deck.commander1}</div>}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
        {allowCreate && (
          <button type="button" onClick={() => setCreating(true)} className="text-amber-500 text-sm hover:underline">
            + New deck
          </button>
        )}
        {others.length > 0 && (
          <button type="button" onClick={() => setShowAll(!showAll)} className="text-amber-500 text-sm hover:underline">
            {showAll ? "Hide other decks" : `Borrow a group deck (${others.length})`}
          </button>
        )}
      </div>

      {showAll && (
        <div className="space-y-1 mt-2">
          {others.map((deck) => (
            <button
              key={`${deck.kind}:${deck.id}`}
              type="button"
              onClick={() => onSelect(deck)}
              className="block w-full bg-zinc-800 rounded px-2 py-1.5 text-left hover:bg-zinc-700"
            >
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <div className="text-zinc-100 text-sm font-semibold">{deck.name}</div>
                  {deck.commander1 && <div className="text-xs text-zinc-500">{deck.commander1}</div>}
                </div>
                <div className="text-xs text-zinc-500 italic">{deck.ownerName}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {own.length === 0 && others.length === 0 && !allowCreate && (
        <div className="text-xs text-zinc-500 italic">
          No {FORMAT_LABELS[format as keyof typeof FORMAT_LABELS] ?? format} decks
        </div>
      )}

      {canCancel && (
        <div className="flex gap-4 mt-2">
          <button type="button" onClick={() => onSelect(null)} className="text-xs text-zinc-400 hover:text-zinc-100">
            No deck
          </button>
          <button type="button" onClick={onCancel} className="text-xs text-zinc-400 hover:text-zinc-100">
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function NewDeckForm({
  format,
  onCreate,
  onCancel,
}: {
  format: string;
  onCreate: (deck: PendingNewDeck) => void;
  onCancel: () => void;
}) {
  const [commander1, setCommander1] = useState("");
  const [commander2, setCommander2] = useState("");
  const [showPartner, setShowPartner] = useState(false);
  const [bracket, setBracket] = useState("");
  const [name, setName] = useState("");
  const [uid] = useState(() => Math.random().toString(36).slice(2, 8));

  const submit = () => {
    const c1 = commander1.trim();
    if (!c1) return;
    onCreate({
      name: name.trim() || c1,
      commander1: c1,
      commander2: commander2.trim() || undefined,
      bracket: bracket ? parseInt(bracket, 10) : undefined,
    });
  };

  return (
    <div className="mt-3 ml-6 space-y-3 bg-zinc-950/60 border border-amber-700/40 rounded-lg p-3">
      <div className="text-sm font-semibold text-amber-400">New deck</div>
      <div>
        <label htmlFor={`nd-c1-${uid}`} className="block text-xs text-zinc-500 mb-1">
          Commander
        </label>
        <CardAutocomplete
          id={`nd-c1-${uid}`}
          name={`nd-c1-${uid}`}
          value={commander1}
          onChange={setCommander1}
          placeholder="Search commanders"
          commanderOnly
        />
      </div>
      {showPartner ? (
        <div>
          <label htmlFor={`nd-c2-${uid}`} className="block text-xs text-zinc-500 mb-1">
            Partner
          </label>
          <CardAutocomplete
            id={`nd-c2-${uid}`}
            name={`nd-c2-${uid}`}
            value={commander2}
            onChange={setCommander2}
            placeholder="Partner or background"
            commanderOnly
          />
        </div>
      ) : (
        <button type="button" onClick={() => setShowPartner(true)} className="text-xs text-zinc-400 hover:text-zinc-100">
          + Partner or background
        </button>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={`nd-name-${uid}`} className="block text-xs text-zinc-500 mb-1">
            Deck name
          </label>
          <input
            id={`nd-name-${uid}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={commander1 || "Same as commander"}
            className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base sm:text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
          />
        </div>
        {hasBrackets(format) && (
          <div>
            <label htmlFor={`nd-br-${uid}`} className="block text-xs text-zinc-500 mb-1">
              Bracket
            </label>
            <select
              id={`nd-br-${uid}`}
              value={bracket}
              onChange={(e) => setBracket(e.target.value)}
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-base sm:text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
            >
              <option value="">Not sure</option>
              {EDH_BRACKETS.map((b) => (
                <option key={b} value={b}>
                  {b} · {BRACKET_DESCRIPTIONS[b as EdhBracket]}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={submit}
          disabled={!commander1.trim()}
          className="px-4 py-2 rounded-lg bg-amber-500 text-zinc-950 font-semibold text-sm disabled:opacity-40 hover:bg-amber-400"
        >
          Use this deck
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-zinc-400 hover:text-zinc-100">
          Back
        </button>
      </div>
      <p className="text-xs text-zinc-500">It&apos;s added to the player&apos;s decks when the game is saved.</p>
    </div>
  );
}
