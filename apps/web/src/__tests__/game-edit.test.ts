import { describe, it, expect } from 'vitest'
import { buildEditGameRequest, previewPlacements, seatsFromGame, type SavedGamePlayer } from '@karakas/shared'

const saved = (over: Partial<SavedGamePlayer> & { id: string }): SavedGamePlayer => ({
  userId: null,
  playgroupPlayerId: null,
  guestName: null,
  deckId: null,
  playgroupPlayerDeckId: null,
  commanderUsed1: null,
  commanderUsed2: null,
  bracketUsed: null,
  isWinner: false,
  placement: 2,
  eliminatedTurn: null,
  ...over,
})

describe('seatsFromGame', () => {
  it('maps players, decks and the winner', () => {
    const { seats, winnerKey, isDraw } = seatsFromGame([
      saved({ id: 'gp1', userId: 'u1', user: { username: 'Yeaksr' }, deckId: 'd1', isWinner: true, placement: 1 }),
      saved({ id: 'gp2', playgroupPlayerId: 'pp1', playgroupPlayer: { name: 'Isabel' }, playgroupPlayerDeckId: 'pd1', eliminatedTurn: 6 }),
      saved({ id: 'gp3', guestName: 'Dan' }),
    ])
    expect(winnerKey).toBe('gp1')
    expect(isDraw).toBe(false)
    expect(seats.map((s) => s.name)).toEqual(['Yeaksr', 'Isabel', 'Dan'])
    expect(seats[0].deck).toEqual({ kind: 'deck', id: 'd1' })
    expect(seats[1].deck).toEqual({ kind: 'playgroupPlayerDeck', id: 'pd1' })
    expect(seats[1].eliminatedTurn).toBe(6)
    expect(seats[2].guestName).toBe('Dan')
  })

  it('detects a draw', () => {
    const { winnerKey, isDraw } = seatsFromGame([
      saved({ id: 'a', guestName: 'A', placement: 1 }),
      saved({ id: 'b', guestName: 'B', placement: 1 }),
    ])
    expect(winnerKey).toBeNull()
    expect(isDraw).toBe(true)
  })
})

describe('buildEditGameRequest', () => {
  it('numbers seats by position, keeps game player ids and lets a new deck replace the old one', () => {
    const { seats } = seatsFromGame([
      saved({ id: 'gp1', userId: 'u1', user: { username: 'A' }, deckId: 'd1' }),
      saved({ id: 'gp2', guestName: 'Dan', eliminatedTurn: 4 }),
    ])
    seats[0] = { ...seats[0], pendingNewDeck: { name: 'Toph', commander1: 'Toph, Hardheaded Teacher' }, eliminatedTurn: 3 }
    seats[1] = { ...seats[1], name: 'Daniel' }
    const req = buildEditGameRequest(
      [...seats, { key: 'new', name: 'C', userId: 'u3', eliminatedTurn: null }],
      { winnerKey: 'gp1', isDraw: false, totalTurns: 8, notes: 'gg' }
    )
    expect(req.winnerSeat).toBe(0)
    expect(req.seats[0]).toMatchObject({
      seat: 0,
      gamePlayerId: 'gp1',
      deck: undefined,
      pendingNewDeck: { commander1: 'Toph, Hardheaded Teacher' },
      eliminatedTurn: null, // the winner survives
    })
    expect(req.seats[1]).toMatchObject({ seat: 1, gamePlayerId: 'gp2', guestName: 'Daniel', eliminatedTurn: 4 })
    expect(req.seats[2]).toMatchObject({ seat: 2, userId: 'u3', gamePlayerId: undefined })
  })

  it('sends no winner on a draw', () => {
    const req = buildEditGameRequest(
      [
        { key: 'a', name: 'A', guestName: 'A', eliminatedTurn: null },
        { key: 'b', name: 'B', guestName: 'B', eliminatedTurn: null },
      ],
      { winnerKey: 'a', isDraw: true, totalTurns: null }
    )
    expect(req.winnerSeat).toBeNull()
    expect(req.isDraw).toBe(true)
  })
})

describe('previewPlacements', () => {
  it('ranks the chosen winner first even if they had an elimination turn', () => {
    const seats = [
      { key: 'a', name: 'A', eliminatedTurn: null },
      { key: 'b', name: 'B', eliminatedTurn: 7 },
      { key: 'c', name: 'C', eliminatedTurn: 3 },
    ]
    const p = previewPlacements(seats, { winnerKey: 'b', isDraw: false })
    expect(p.get('b')).toMatchObject({ placement: 1, isWinner: true })
    expect(p.get('a')?.placement).toBe(2)
    expect(p.get('c')).toMatchObject({ placement: 3, isFirstOut: true })
  })
})
