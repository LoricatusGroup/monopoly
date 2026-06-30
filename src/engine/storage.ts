// ============================================================
// LOCAL STORAGE — Save/Load game state (#10)
// ============================================================
import type { GameState } from '../types';

const SAVE_KEY = 'monopoly_save';

export function saveGame(state: GameState): void {
    try {
        const serialized = JSON.stringify(state);
        localStorage.setItem(SAVE_KEY, serialized);
    } catch (e) {
        console.error('[Monopoly] Failed to save game:', e);
    }
}

const VALID_PHASES = [
    'setup', 'rolling', 'moving', 'landed', 'card-drawn',
    'turn-end', 'auction', 'trading', 'game-over',
];

/**
 * Structural validation for persisted/tampered state. Anything that doesn't
 * look like a real GameState is rejected so it can't be spread into the reducer.
 */
function isValidGameState(s: unknown): s is GameState {
    if (!s || typeof s !== 'object') return false;
    const g = s as Record<string, unknown>;
    if (!Array.isArray(g.players)) return false;
    if (typeof g.phase !== 'string' || !VALID_PHASES.includes(g.phase)) return false;
    if (typeof g.currentPlayerIndex !== 'number' || g.currentPlayerIndex < 0) return false;
    if (!g.ownedProperties || typeof g.ownedProperties !== 'object') return false;
    const playersOk = g.players.every((p) => {
        if (!p || typeof p !== 'object') return false;
        const pl = p as Record<string, unknown>;
        return typeof pl.id === 'string'
            && typeof pl.money === 'number'
            && typeof pl.position === 'number';
    });
    if (!playersOk) return false;
    if (g.players.length > 0 && g.currentPlayerIndex >= g.players.length) return false;
    return true;
}

export function loadGame(): GameState | null {
    try {
        const serialized = localStorage.getItem(SAVE_KEY);
        if (!serialized) return null;
        const state: unknown = JSON.parse(serialized);
        if (!isValidGameState(state)) {
            console.warn('[Monopoly] Discarding malformed saved game.');
            return null;
        }
        return state;
    } catch (e) {
        console.error('[Monopoly] Failed to load game:', e);
        return null;
    }
}

export function clearSave(): void {
    localStorage.removeItem(SAVE_KEY);
}

export function hasSavedGame(): boolean {
    return localStorage.getItem(SAVE_KEY) !== null;
}
