import { useState, useEffect, useMemo } from "react";
import {
  View, Text, TextInput, Pressable, ScrollView, StyleSheet, Alert, ActivityIndicator,
} from "react-native";
import { useLocalSearchParams, useRouter, Stack } from "expo-router";
import {
  buildEditGameRequest,
  previewPlacements,
  seatsFromGame,
  type EditSeat,
  type PendingNewDeck,
  type SavedGamePlayer,
} from "@karakas/shared";
import { apiFetch } from "../../../../src/lib/api";
import { useAuth } from "../../../../src/contexts/auth-context";
import {
  DeckPicker,
  collectGroupDecks,
  type ApiDeck,
  type DeckSummary,
  type GroupDeck,
} from "../../../../src/components/DeckPicker";
import { colors, spacing, fontSize } from "../../../../src/constants/theme";

const ORDINALS = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"];

type GameDetail = {
  id: string;
  format: string;
  playgroupId: string | null;
  totalTurns: number | null;
  notes: string | null;
  players: (SavedGamePlayer & {
    deck: ApiDeck | null;
    playgroupPlayerDeck: ApiDeck | null;
  })[];
};

type Member = { user: { id: string; username: string; decks: ApiDeck[] } };
type GroupPlayer = { id: string; name: string; linkedUser: { id: string; username: string } | null; decks: ApiDeck[] };

const sameDeck = (a?: { kind: string; id: string }, b?: { kind: string; id: string }) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

export default function EditGameScreen() {
  const { id, seat: focusSeat } = useLocalSearchParams<{ id: string; seat?: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id;
  const username = user?.username;

  const [game, setGame] = useState<GameDetail | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [groupPlayers, setGroupPlayers] = useState<GroupPlayer[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [seats, setSeats] = useState<EditSeat[]>([]);
  const [winnerKey, setWinnerKey] = useState<string | null>(null);
  const [isDraw, setIsDraw] = useState(false);
  const [totalTurns, setTotalTurns] = useState("");
  const [notes, setNotes] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [swapping, setSwapping] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { game: g } = await apiFetch<{ game: GameDetail }>(`/api/v1/games/${id}`);
        if (cancelled) return;
        const start = seatsFromGame(g.players);
        setGame(g);
        setSeats(start.seats);
        setWinnerKey(start.winnerKey);
        setIsDraw(start.isDraw);
        setTotalTurns(g.totalTurns?.toString() ?? "");
        setNotes(g.notes ?? "");

        // Who could have played, and their decks. Editors outside the playgroup still get the basics.
        if (g.playgroupId) {
          const pg = await apiFetch<{ playgroup: { members: Member[]; players: GroupPlayer[] } }>(
            `/api/v1/playgroups/${g.playgroupId}`,
          ).catch(() => null);
          if (!cancelled && pg) {
            setMembers(pg.playgroup.members);
            setGroupPlayers(pg.playgroup.players);
          }
        } else if (userId && username) {
          const own = await apiFetch<{ decks: ApiDeck[] }>("/api/v1/decks").catch(() => ({ decks: [] }));
          if (!cancelled) setMembers([{ user: { id: userId, username, decks: own.decks } }]);
        }
      } catch {
        // handled by the "not found" state
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, userId, username]);

  const groupDecks = useMemo(() => collectGroupDecks(members, groupPlayers), [members, groupPlayers]);
  const allDecks = useMemo(() => {
    const used: GroupDeck[] = [];
    for (const p of game?.players ?? []) {
      if (p.deck) used.push({ ...p.deck, kind: "deck", ownerName: "" });
      else if (p.playgroupPlayerDeck) used.push({ ...p.playgroupPlayerDeck, kind: "playgroupPlayerDeck", ownerName: "" });
    }
    const seen = new Set(groupDecks.map((d) => `${d.kind}:${d.id}`));
    return [...groupDecks, ...used.filter((d) => !seen.has(`${d.kind}:${d.id}`))];
  }, [groupDecks, game]);

  const ownDecksFor = (seat: EditSeat): GroupDeck[] => {
    const member = seat.userId ? members.find((m) => m.user.id === seat.userId) : undefined;
    const pp = seat.playgroupPlayerId ? groupPlayers.find((p) => p.id === seat.playgroupPlayerId) : undefined;
    return groupDecks.filter(
      (d) =>
        (d.kind === "deck" && member?.user.decks.some((x) => x.id === d.id)) ||
        (d.kind === "playgroupPlayerDeck" && pp?.decks.some((x) => x.id === d.id)),
    );
  };

  const placements = previewPlacements(seats, { winnerKey, isDraw });

  const update = (key: string, patch: Partial<EditSeat>) =>
    setSeats((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));

  const seatedUsers = new Set(seats.map((s) => s.userId).filter(Boolean));
  const seatedPlayers = new Set(seats.map((s) => s.playgroupPlayerId).filter(Boolean));
  const candidates = [
    ...members
      .filter((m) => !seatedUsers.has(m.user.id))
      .map((m) => ({ key: `m:${m.user.id}`, name: m.user.username, userId: m.user.id as string | undefined, playgroupPlayerId: undefined as string | undefined })),
    ...groupPlayers
      .filter((p) => !seatedPlayers.has(p.id) && !(p.linkedUser && seatedUsers.has(p.linkedUser.id)))
      .filter((p) => !(p.linkedUser && members.some((m) => m.user.id === p.linkedUser!.id)))
      .map((p) => ({ key: `p:${p.id}`, name: p.linkedUser?.username ?? p.name, userId: p.linkedUser?.id, playgroupPlayerId: p.id as string | undefined })),
  ];

  const identityFor = (candidateKey: string): Partial<EditSeat> => {
    if (candidateKey === "guest") {
      return { userId: undefined, playgroupPlayerId: undefined, guestName: "Guest", name: "Guest", pendingNewDeck: undefined };
    }
    const c = candidates.find((x) => x.key === candidateKey)!;
    return { userId: c.userId, playgroupPlayerId: c.playgroupPlayerId, guestName: undefined, name: c.name };
  };

  const summaryFor = (seat: EditSeat): DeckSummary | null => {
    const commanders = [seat.commanderUsed1, seat.commanderUsed2].filter(Boolean).join(" + ");
    if (seat.pendingNewDeck) {
      return { title: seat.pendingNewDeck.name, subtitle: commanders, badge: { text: "New deck", color: colors.amber } };
    }
    if (seat.deck) {
      const deck = allDecks.find((d) => sameDeck(d, seat.deck));
      const owned = ownDecksFor(seat).some((d) => sameDeck(d, seat.deck));
      return {
        title: deck?.name ?? (commanders || "Selected deck"),
        subtitle: commanders,
        badge: deck && deck.ownerName && !owned ? { text: `Borrowed from ${deck.ownerName}`, color: colors.blue } : undefined,
      };
    }
    if (commanders) return { title: commanders, badge: { text: "Commander only, no deck", color: colors.textSecondary } };
    return null;
  };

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

  const removeSeat = (seat: EditSeat) =>
    Alert.alert("Remove player?", `${seat.name} will be taken out of this game.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setSeats((prev) => prev.filter((s) => s.key !== seat.key));
          if (winnerKey === seat.key) setWinnerKey(null);
        },
      },
    ]);

  const handleSave = async () => {
    if (!game) return;
    if (seats.length < 2) return Alert.alert("Not enough players", "A game needs at least 2 players.");
    if (!isDraw && !seats.some((s) => s.key === winnerKey)) {
      return Alert.alert("No winner", "Tap the crown on the winner, or mark the game as a draw.");
    }
    const turns = totalTurns.trim() === "" ? null : Number(totalTurns);
    if (turns !== null && (!Number.isInteger(turns) || turns < 0)) {
      return Alert.alert("Turns", "Turns must be a whole number.");
    }
    setSaving(true);
    try {
      await apiFetch(`/api/v1/games/${id}`, {
        method: "PUT",
        body: JSON.stringify(
          buildEditGameRequest(seats, { winnerKey, isDraw, totalTurns: turns, notes: notes.trim() || null }),
        ),
      });
      router.back();
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <View style={styles.center}><ActivityIndicator color={colors.amber} /></View>;
  if (!game) return <View style={styles.center}><Text style={styles.muted}>Game not found</Text></View>;

  return (
    <>
      <Stack.Screen options={{ title: "Edit Game" }} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.headerRow}>
          <Text style={styles.sectionTitle}>Players ({seats.length})</Text>
          <Pressable
            onPress={() => {
              setIsDraw(!isDraw);
              if (!isDraw) setWinnerKey(null);
            }}
            style={[styles.drawToggle, isDraw && styles.drawToggleActive]}
          >
            <Text style={[styles.drawText, isDraw && styles.drawTextActive]}>Draw</Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>Tap the crown to set the winner. Places follow from who was knocked out, and when.</Text>

        {seats.map((seat, i) => {
          const isWinner = !isDraw && winnerKey === seat.key;
          const place = placements.get(seat.key)?.placement;
          const isGuest = !seat.userId && !seat.playgroupPlayerId;
          return (
            <View
              key={seat.key}
              style={[styles.card, isWinner && styles.cardWinner, focusSeat === seat.key && styles.cardFocus]}
            >
              <View style={styles.cardHeader}>
                <View style={[styles.dot, { backgroundColor: colors.playerColors[i % 6] }]} />
                {isGuest ? (
                  <TextInput
                    style={styles.nameInput}
                    value={seat.name}
                    onChangeText={(name) => update(seat.key, { name })}
                    placeholderTextColor={colors.textMuted}
                  />
                ) : (
                  <Text style={styles.name} numberOfLines={1}>{seat.name}</Text>
                )}
                {place != null && <Text style={[styles.place, isWinner && { color: colors.amber }]}>{ORDINALS[place - 1] ?? `${place}th`}</Text>}
                <Pressable
                  onPress={() => setWinner(seat.key)}
                  style={[styles.crown, isWinner && styles.crownActive]}
                  accessibilityLabel={isWinner ? `${seat.name} is the winner` : `Make ${seat.name} the winner`}
                >
                  <Text style={[styles.crownText, isWinner && styles.crownTextActive]}>👑{isWinner ? " Winner" : ""}</Text>
                </Pressable>
                {seats.length > 2 && (
                  <Pressable onPress={() => removeSeat(seat)} style={styles.remove} hitSlop={6}>
                    <Text style={styles.removeText}>✕</Text>
                  </Pressable>
                )}
              </View>

              <DeckPicker
                format={game.format}
                ownDecks={ownDecksFor(seat)}
                allGroupDecks={groupDecks}
                summary={summaryFor(seat)}
                canCreate={!isGuest}
                onSelect={(d) => selectDeck(seat.key, d)}
                onCreate={(d) => createDeck(seat.key, d)}
              />

              <View style={styles.row}>
                <Text style={styles.rowLabel}>Out on turn</Text>
                <TextInput
                  style={[styles.turnInput, isWinner && { opacity: 0.4 }]}
                  editable={!isWinner}
                  keyboardType="number-pad"
                  value={seat.eliminatedTurn?.toString() ?? ""}
                  placeholder={isWinner ? "—" : "alive"}
                  placeholderTextColor={colors.textMuted}
                  onChangeText={(t) => update(seat.key, { eliminatedTurn: t ? Math.max(1, parseInt(t, 10) || 1) : null })}
                />
                <Pressable onPress={() => setSwapping(swapping === seat.key ? null : seat.key)} hitSlop={6}>
                  <Text style={styles.link}>Wrong player?</Text>
                </Pressable>
              </View>

              {swapping === seat.key && (
                <View style={styles.options}>
                  {candidates.map((c) => (
                    <Pressable
                      key={c.key}
                      style={styles.option}
                      onPress={() => {
                        update(seat.key, identityFor(c.key));
                        setSwapping(null);
                      }}
                    >
                      <Text style={styles.optionText}>Swap in {c.name}</Text>
                    </Pressable>
                  ))}
                  {!isGuest && (
                    <Pressable
                      style={styles.option}
                      onPress={() => {
                        update(seat.key, identityFor("guest"));
                        setSwapping(null);
                      }}
                    >
                      <Text style={styles.optionText}>Swap in a guest</Text>
                    </Pressable>
                  )}
                  {candidates.length === 0 && isGuest && <Text style={styles.muted}>Everyone is already seated.</Text>}
                </View>
              )}
            </View>
          );
        })}

        {showAdd ? (
          <View style={styles.options}>
            <Text style={styles.rowLabel}>Add a player who was there</Text>
            {candidates.map((c) => (
              <Pressable
                key={c.key}
                style={styles.option}
                onPress={() => {
                  setSeats((prev) => [...prev, { key: `new-${Date.now()}`, eliminatedTurn: null, ...identityFor(c.key) } as EditSeat]);
                  setShowAdd(false);
                }}
              >
                <Text style={styles.optionText}>{c.name}</Text>
              </Pressable>
            ))}
            <Pressable
              style={styles.option}
              onPress={() => {
                setSeats((prev) => [...prev, { key: `new-${Date.now()}`, eliminatedTurn: null, ...identityFor("guest") } as EditSeat]);
                setShowAdd(false);
              }}
            >
              <Text style={styles.optionText}>+ Guest player</Text>
            </Pressable>
            <Pressable onPress={() => setShowAdd(false)} style={styles.option}>
              <Text style={styles.muted}>Cancel</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable style={styles.addButton} onPress={() => setShowAdd(true)}>
            <Text style={styles.addText}>+ Add Player</Text>
          </Pressable>
        )}

        <Text style={[styles.sectionTitle, { marginTop: spacing.lg }]}>Details</Text>
        <Text style={styles.rowLabel}>Total turns</Text>
        <TextInput
          style={styles.input}
          value={totalTurns}
          onChangeText={setTotalTurns}
          keyboardType="number-pad"
          placeholder="—"
          placeholderTextColor={colors.textMuted}
        />
        <Text style={[styles.rowLabel, { marginTop: spacing.md }]}>Notes</Text>
        <TextInput
          style={[styles.input, styles.textArea]}
          value={notes}
          onChangeText={setNotes}
          placeholder="Anything memorable?"
          placeholderTextColor={colors.textMuted}
          multiline
        />

        <Pressable
          style={[styles.saveButton, saving && { opacity: 0.5 }]}
          onPress={handleSave}
          disabled={saving}
        >
          {saving ? <ActivityIndicator color="#09090b" /> : <Text style={styles.saveText}>Save changes</Text>}
        </Pressable>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 3 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background },
  muted: { color: colors.textMuted, fontSize: fontSize.sm },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionTitle: { fontSize: fontSize.lg, fontWeight: "700", color: colors.text },
  hint: { fontSize: fontSize.sm, color: colors.textMuted, marginTop: spacing.xs, marginBottom: spacing.sm },
  drawToggle: { borderWidth: 1, borderColor: colors.border, borderRadius: 16, paddingVertical: 6, paddingHorizontal: spacing.md },
  drawToggleActive: { borderColor: colors.amber, backgroundColor: "rgba(245,158,11,0.15)" },
  drawText: { color: colors.textSecondary, fontSize: fontSize.sm },
  drawTextActive: { color: colors.amber, fontWeight: "700" },
  card: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: spacing.md, marginBottom: spacing.sm },
  cardWinner: { borderColor: colors.amber },
  cardFocus: { borderColor: colors.amberLight, borderWidth: 2 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 12, height: 12, borderRadius: 6 },
  name: { flex: 1, fontSize: fontSize.md, fontWeight: "600", color: colors.text },
  nameInput: { flex: 1, fontSize: fontSize.md, fontWeight: "600", color: colors.text, paddingVertical: 4 },
  place: { fontSize: fontSize.sm, color: colors.textMuted, fontVariant: ["tabular-nums"] },
  crown: { minWidth: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.sm },
  crownActive: { backgroundColor: colors.amber, borderColor: colors.amber },
  crownText: { fontSize: fontSize.sm, color: colors.textSecondary },
  crownTextActive: { color: "#09090b", fontWeight: "700" },
  remove: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.surfaceLight, alignItems: "center", justifyContent: "center" },
  removeText: { color: colors.textSecondary },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.md, marginLeft: spacing.xl },
  rowLabel: { fontSize: fontSize.sm, color: colors.textSecondary },
  turnInput: { width: 72, backgroundColor: colors.surfaceLight, borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: spacing.sm, paddingVertical: 6, fontSize: 16, color: colors.text },
  link: { fontSize: fontSize.sm, color: colors.textMuted, marginLeft: "auto" },
  options: { marginTop: spacing.sm, marginLeft: spacing.xl, backgroundColor: colors.surfaceLight, borderRadius: 8, padding: spacing.sm },
  option: { paddingVertical: 10 },
  optionText: { color: colors.text, fontSize: fontSize.md },
  addButton: { borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, borderRadius: 8, paddingVertical: spacing.md, alignItems: "center", marginTop: spacing.xs },
  addText: { color: colors.amber, fontWeight: "600" },
  input: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: spacing.md, paddingVertical: 10, fontSize: 16, color: colors.text, marginTop: spacing.xs },
  textArea: { minHeight: 80, textAlignVertical: "top" },
  saveButton: { backgroundColor: colors.amber, borderRadius: 12, paddingVertical: spacing.md, alignItems: "center", marginTop: spacing.xl },
  saveText: { color: "#09090b", fontWeight: "700", fontSize: fontSize.lg },
});
