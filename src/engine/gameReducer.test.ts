import { describe, it, expect } from 'vitest';
import { gameReducer, createInitialState, DEFAULT_HOUSE_RULES } from './gameReducer';
import { calculateNetWorth } from './gameLogic';
import type { GameState, Player, OwnedProperty } from '../types';

function player(id: string, over: Partial<Player> = {}): Player {
    return {
        id, name: id.toUpperCase(), color: '#fff', token: id, money: 1500,
        position: 0, inJail: false, jailTurns: 0, hasGetOutOfJailCard: 0,
        isBankrupt: false, properties: [], isBot: false, ...over,
    };
}

function owned(spaceId: number, ownerId: string, over: Partial<OwnedProperty> = {}): OwnedProperty {
    return { spaceId, ownerId, houses: 0, hasHotel: false, isMortgaged: false, ...over };
}

function game(over: Partial<GameState> = {}): GameState {
    return { ...createInitialState(), phase: 'turn-end', players: [player('p1'), player('p2')], ...over };
}

describe('gameReducer — audit fixes', () => {
    it('handles TRY_JAIL_DOUBLES instead of silently dropping it', () => {
        const s = game({
            phase: 'rolling',
            players: [player('p1', { inJail: true, jailTurns: 0 }), player('p2')],
            currentPlayerIndex: 0,
        });
        const r = gameReducer(s, { type: 'TRY_JAIL_DOUBLES' });
        // Old reducer had no case → returned state unchanged (dice still null).
        expect(r).not.toBe(s);
        expect(r.dice).not.toBeNull();
    });

    it('routes a rent-driven bankruptcy estate to the remembered creditor', () => {
        const s = game({
            players: [player('p1', { money: -100, properties: [1] }), player('p2', { money: 1500, properties: [3] }), player('p3')],
            ownedProperties: { 1: owned(1, 'p1'), 3: owned(3, 'p2') },
            currentPlayerIndex: 0,
            pendingCreditorId: 'p2',
        });
        const r = gameReducer(s, { type: 'DECLARE_BANKRUPTCY' });
        const p1 = r.players.find(p => p.id === 'p1')!;
        const p2 = r.players.find(p => p.id === 'p2')!;
        expect(p1.isBankrupt).toBe(true);
        expect(r.ownedProperties[1].ownerId).toBe('p2'); // estate to creditor, not bank
        expect(p2.properties).toContain(1);
        expect(p2.money).toBe(1400); // 1500 + (-100) claws back the over-credit
    });

    it('returns a departing player\'s houses to the bank supply', () => {
        const s = game({
            players: [player('p1', { properties: [1] }), player('p2')],
            ownedProperties: { 1: owned(1, 'p1', { houses: 3 }) },
            houses_available: 29,
            currentPlayerIndex: 1, // not p1's turn → no END_TURN recursion
        });
        const r = gameReducer(s, { type: 'PLAYER_LEFT', uid: 'p1' });
        expect(r.houses_available).toBe(32);
        expect(r.ownedProperties[1]).toBeUndefined();
    });

    it('cancels a trade whose requested property is not owned by the target', () => {
        const s = game({
            phase: 'trading',
            players: [player('p1', { properties: [1] }), player('p2', { properties: [] })],
            ownedProperties: { 1: owned(1, 'p1') },
            tradeOffer: { fromPlayerId: 'p1', toPlayerId: 'p2', offeredProperties: [1], requestedProperties: [3], offeredMoney: 0, requestedMoney: 0 },
        });
        const r = gameReducer(s, { type: 'ACCEPT_TRADE' });
        expect(r.tradeOffer).toBeNull();
        const p1 = r.players.find(p => p.id === 'p1')!;
        expect(p1.properties).toEqual([1]); // no ghost property 3, still owns 1
        expect(r.ownedProperties[1].ownerId).toBe('p1');
    });

    it('executes a valid trade and swaps ownership', () => {
        const s = game({
            phase: 'trading',
            players: [player('p1', { properties: [1] }), player('p2', { properties: [3] })],
            ownedProperties: { 1: owned(1, 'p1'), 3: owned(3, 'p2') },
            tradeOffer: { fromPlayerId: 'p1', toPlayerId: 'p2', offeredProperties: [1], requestedProperties: [3], offeredMoney: 0, requestedMoney: 0 },
        });
        const r = gameReducer(s, { type: 'ACCEPT_TRADE' });
        expect(r.ownedProperties[1].ownerId).toBe('p2');
        expect(r.ownedProperties[3].ownerId).toBe('p1');
        expect(r.players.find(p => p.id === 'p1')!.properties).toEqual([3]);
        expect(r.players.find(p => p.id === 'p2')!.properties).toEqual([1]);
    });

    it('blocks a self-trade', () => {
        const s = game({
            players: [player('p1', { properties: [1] })],
            ownedProperties: { 1: owned(1, 'p1') },
        });
        const r = gameReducer(s, { type: 'PROPOSE_TRADE', offer: { fromPlayerId: 'p1', toPlayerId: 'p1', offeredProperties: [1], requestedProperties: [], offeredMoney: 0, requestedMoney: 0 } });
        expect(r).toBe(s);
    });

    it('applies the income-tax 10% house rule on the 200k tax space', () => {
        const s = game({
            phase: 'moving',
            players: [player('p1', { position: 0, money: 300, properties: [] })],
            currentPlayerIndex: 0,
            houseRules: { ...DEFAULT_HOUSE_RULES, incomeTax_percentage: true },
        });
        // Teleport onto space 4 (the 200k tax). 10% of net worth 300 = 30 < 200.
        const r = gameReducer(s, { type: 'MOVE_TELEPORT', position: 4, passedGo: false });
        expect(r.players[0].money).toBe(270);
    });

    it('rejects mortgaging while a group-mate still has buildings', () => {
        const s = game({
            players: [player('p1', { properties: [1, 3] })],
            currentPlayerIndex: 0,
            ownedProperties: { 1: owned(1, 'p1'), 3: owned(3, 'p1', { houses: 2 }) },
        });
        const r = gameReducer(s, { type: 'MORTGAGE_PROPERTY', spaceId: 1 });
        expect(r).toBe(s); // no-op
    });

    it('values a hotel as 5x house cost in net worth', () => {
        const s = game({
            players: [player('p1', { money: 0, properties: [1] })],
            ownedProperties: { 1: owned(1, 'p1', { hasHotel: true }) },
        });
        // brown #1: price 60, houseCost 50 → 60 + 5*50 = 310
        expect(calculateNetWorth(s, 'p1')).toBe(310);
    });
});
