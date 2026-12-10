import { useEffect, useState } from "react";
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet, Image } from "react-native";
import {
  FORMAT_LABELS,
  EDH_BRACKETS,
  hasBrackets,
  isCommanderFormat,
  type DeckKind,
  type PendingNewDeck,
} from "@karakas/shared";
import { apiFetch } from "../lib/api";
import { colors, spacing, fontSize } from "../constants/theme";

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
  badge?: { text: string; color: string };
  imageUrl?: string;
};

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
 * A seat's deck: shows the current choice, or lets you pick one of the
 * player's decks, borrow a group deck, register a new deck, or play without one.
 */
export function DeckPicker({
  format,
  ownDecks,
  allGroupDecks,
  summary,
  canCreate,
  onSelect,
  onCreate,
}: {
  format: string;
  ownDecks: GroupDeck[];
  allGroupDecks: GroupDeck[];
  summary: DeckSummary | null;
  /** Registered players in commander formats can get a new deck */
  canCreate: boolean;
  onSelect: (deck: GroupDeck | null) => void;
  onCreate: (deck: PendingNewDeck) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const isOwn = (d: GroupDeck) => ownDecks.some((o) => o.id === d.id && o.kind === d.kind);
  const own = ownDecks.filter((d) => d.format === format);
  const others = allGroupDecks.filter((d) => d.format === format && !isOwn(d));
  const allowCreate = canCreate && isCommanderFormat(format);
  const choose = (deck: GroupDeck | null) => {
    onSelect(deck);
    setPicking(false);
  };

  if (creating) {
    return (
      <NewDeckForm
        format={format}
        onCancel={() => setCreating(false)}
        onCreate={(d) => {
          onCreate(d);
          setCreating(false);
          setPicking(false);
        }}
      />
    );
  }

  if (summary && !picking) {
    return (
      <View style={styles.section}>
        <View style={styles.selected}>
          {summary.imageUrl && <Image source={{ uri: summary.imageUrl }} style={styles.art} />}
          <View style={{ flex: 1 }}>
            <Text style={styles.name} numberOfLines={1}>{summary.title}</Text>
            {summary.subtitle && summary.subtitle !== summary.title && (
              <Text style={styles.cmd} numberOfLines={1}>{summary.subtitle}</Text>
            )}
            {summary.badge && (
              <Text style={[styles.badge, { color: summary.badge.color }]}>{summary.badge.text}</Text>
            )}
          </View>
          <Pressable onPress={() => setPicking(true)} hitSlop={10}>
            <Text style={styles.change}>Change</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.section}>
      {own.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.list}>
            {own.map((deck) => (
              <Pressable key={`${deck.kind}:${deck.id}`} style={styles.chip} onPress={() => choose(deck)}>
                <Text style={styles.chipName}>{deck.name}</Text>
                {deck.commander1 && <Text style={styles.chipCmd} numberOfLines={1}>{deck.commander1}</Text>}
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}

      <View style={styles.links}>
        {allowCreate && (
          <Pressable onPress={() => setCreating(true)} style={styles.browseToggle}>
            <Text style={styles.browseText}>+ New deck</Text>
          </Pressable>
        )}
        {others.length > 0 && (
          <Pressable onPress={() => setShowAll(!showAll)} style={styles.browseToggle}>
            <Text style={styles.browseText}>
              {showAll ? "Hide other decks" : `Borrow a group deck (${others.length})`}
            </Text>
          </Pressable>
        )}
      </View>

      {showAll && (
        <View style={styles.allList}>
          {others.map((deck) => (
            <Pressable key={`${deck.kind}:${deck.id}`} style={styles.allChip} onPress={() => choose(deck)}>
              <View style={{ flex: 1 }}>
                <Text style={styles.chipName}>{deck.name}</Text>
                {deck.commander1 && <Text style={styles.chipCmd}>{deck.commander1}</Text>}
              </View>
              <Text style={styles.owner}>{deck.ownerName}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {own.length === 0 && others.length === 0 && !allowCreate && (
        <Text style={styles.none}>No {FORMAT_LABELS[format as keyof typeof FORMAT_LABELS] ?? format} decks</Text>
      )}

      {summary && (
        <View style={styles.pickerActions}>
          <Pressable onPress={() => choose(null)} hitSlop={8}>
            <Text style={styles.change}>No deck</Text>
          </Pressable>
          <Pressable onPress={() => setPicking(false)} hitSlop={8}>
            <Text style={styles.change}>Cancel</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** Commander name field with Scryfall suggestions. */
function CommanderField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const q = value.trim();
    if (!focused || q.length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      apiFetch<{ suggestions: { name: string }[] }>(
        `/api/cards/autocomplete?commander=true&q=${encodeURIComponent(q)}`,
        { skipAuth: true },
      )
        .then((d) => {
          if (!cancelled) setSuggestions(d.suggestions.map((s) => s.name).filter((n) => n !== q).slice(0, 5));
        })
        .catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value, focused]);

  return (
    <View>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        autoCorrect={false}
        autoCapitalize="words"
      />
      {suggestions.map((name) => (
        <Pressable
          key={name}
          style={styles.suggestion}
          onPress={() => {
            onChange(name);
            setSuggestions([]);
            setFocused(false);
          }}
        >
          <Text style={styles.suggestionText}>{name}</Text>
        </Pressable>
      ))}
    </View>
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
  const [bracket, setBracket] = useState<number | undefined>(undefined);
  const [name, setName] = useState("");

  const submit = () => {
    const c1 = commander1.trim();
    if (!c1) return;
    onCreate({
      name: name.trim() || c1,
      commander1: c1,
      commander2: commander2.trim() || undefined,
      bracket,
    });
  };

  return (
    <View style={[styles.section, styles.newDeck]}>
      <Text style={styles.newDeckTitle}>New deck</Text>
      <Text style={styles.label}>Commander</Text>
      <CommanderField value={commander1} onChange={setCommander1} placeholder="Search commanders" />
      {showPartner ? (
        <>
          <Text style={styles.label}>Partner</Text>
          <CommanderField value={commander2} onChange={setCommander2} placeholder="Partner or background" />
        </>
      ) : (
        <Pressable onPress={() => setShowPartner(true)} style={styles.browseToggle}>
          <Text style={styles.change}>+ Partner or background</Text>
        </Pressable>
      )}
      <Text style={styles.label}>Deck name</Text>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder={commander1 || "Same as commander"}
        placeholderTextColor={colors.textMuted}
      />
      {hasBrackets(format) && (
        <>
          <Text style={styles.label}>Bracket</Text>
          <View style={styles.brackets}>
            {EDH_BRACKETS.map((b) => (
              <Pressable
                key={b}
                onPress={() => setBracket(bracket === b ? undefined : b)}
                style={[styles.bracket, bracket === b && styles.bracketActive]}
              >
                <Text style={[styles.bracketText, bracket === b && styles.bracketTextActive]}>{b}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
      <View style={styles.newDeckActions}>
        <Pressable
          onPress={submit}
          disabled={!commander1.trim()}
          style={[styles.useButton, !commander1.trim() && { opacity: 0.4 }]}
        >
          <Text style={styles.useButtonText}>Use this deck</Text>
        </Pressable>
        <Pressable onPress={onCancel} hitSlop={8}>
          <Text style={styles.change}>Back</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>It's added to the player's decks when the game is saved.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: spacing.sm, marginLeft: spacing.xl },
  selected: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  art: { width: 56, height: 40, borderRadius: 4, borderWidth: 1, borderColor: colors.border },
  name: { fontSize: fontSize.md, color: colors.amber, fontWeight: "600" },
  cmd: { fontSize: fontSize.sm, color: colors.textMuted },
  badge: { fontSize: fontSize.sm, fontStyle: "italic" },
  change: { fontSize: fontSize.sm, color: colors.textSecondary },
  list: { flexDirection: "row", gap: spacing.sm },
  chip: { backgroundColor: colors.surfaceLight, borderRadius: 6, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, maxWidth: 140 },
  chipName: { fontSize: fontSize.sm, color: colors.text, fontWeight: "600" },
  chipCmd: { fontSize: 11, color: colors.textMuted },
  links: { flexDirection: "row", flexWrap: "wrap", columnGap: spacing.lg },
  browseToggle: { marginTop: spacing.xs, paddingVertical: spacing.xs },
  browseText: { fontSize: fontSize.sm, color: colors.amber },
  allList: { marginTop: spacing.xs, gap: spacing.xs },
  allChip: { flexDirection: "row", alignItems: "center", backgroundColor: colors.surfaceLight, borderRadius: 6, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
  owner: { fontSize: 11, color: colors.textMuted, fontStyle: "italic" },
  none: { fontSize: fontSize.sm, color: colors.textMuted, fontStyle: "italic" },
  pickerActions: { flexDirection: "row", gap: spacing.lg, marginTop: spacing.sm },
  newDeck: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.amberDark, borderRadius: 8, padding: spacing.sm, gap: spacing.xs },
  newDeckTitle: { fontSize: fontSize.md, color: colors.amber, fontWeight: "700" },
  label: { fontSize: 12, color: colors.textMuted, marginTop: spacing.xs },
  input: { backgroundColor: colors.surfaceLight, borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: spacing.sm, paddingVertical: 8, fontSize: 16, color: colors.text },
  suggestion: { paddingVertical: 8, paddingHorizontal: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surfaceLight },
  suggestionText: { fontSize: fontSize.sm, color: colors.text },
  brackets: { flexDirection: "row", gap: spacing.sm },
  bracket: { width: 40, height: 40, borderRadius: 6, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center" },
  bracketActive: { borderColor: colors.amber, backgroundColor: "rgba(245,158,11,0.15)" },
  bracketText: { color: colors.textSecondary, fontSize: fontSize.md },
  bracketTextActive: { color: colors.amber, fontWeight: "700" },
  newDeckActions: { flexDirection: "row", alignItems: "center", gap: spacing.lg, marginTop: spacing.sm },
  useButton: { backgroundColor: colors.amber, borderRadius: 8, paddingVertical: 10, paddingHorizontal: spacing.md },
  useButtonText: { color: "#09090b", fontWeight: "700", fontSize: fontSize.sm },
  hint: { fontSize: 11, color: colors.textMuted, marginTop: spacing.xs },
});
