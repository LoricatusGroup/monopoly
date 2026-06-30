import { useReducer, type ReactNode, useMemo, useEffect, useCallback, useState, useRef } from 'react';
import type { GameAction, GameState } from '../types';
import { gameReducer, createInitialState } from './gameReducer';
import { saveGame, loadGame } from './storage';
import { db, auth } from './firebase';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';

import { GameContext } from './GameContextCore';

export function GameProvider({ children }: { children: ReactNode }) {
    const [localUid, setLocalUid] = useState<string | null>(null);

    const [state, rawDispatch] = useReducer(gameReducer, undefined, () => {
        const saved = loadGame();
        if (saved) {
            const initial = createInitialState();
            return {
                ...initial,
                ...saved,
                houseRules: {
                    ...initial.houseRules,
                    ...(saved.houseRules || {})
                },
            };
        }
        return createInitialState();
    });

    // Always-fresh snapshot of the state for the dispatch closure, so the
    // reducer is run EXACTLY ONCE per action (no second, divergent run for the
    // cloud write) and back-to-back dispatches chain off the latest state.
    const stateRef = useRef<GameState>(state);
    useEffect(() => { stateRef.current = state; }, [state]);

    // Monotonic version stamped onto each Firestore write. Lets us ignore our
    // own delayed echo snapshots (which would otherwise roll back a fast
    // multi-step movement sequence to an earlier, already-superseded state).
    const versionRef = useRef(0);

    // Firebase Auth figyelő
    useEffect(() => {
        return onAuthStateChanged(auth, (user) => {
            setLocalUid(user?.uid || null);
        });
    }, []);

    // Firestore szinkronizáció (felhő → lokál)
    useEffect(() => {
        if (!state.roomId) return;
        console.log(`📡 [Loricatus] Kapcsolódás a szobához: ${state.roomId}`);
        const unsubscribe = onSnapshot(doc(db, 'games', state.roomId), (snapshot) => {
            if (!snapshot.exists()) return;
            const raw = snapshot.data() as GameState & { __v?: number };
            const incomingVersion = raw.__v ?? 0;
            // Drop stale echoes of our own writes (older than what we've applied).
            if (incomingVersion < versionRef.current) return;
            versionRef.current = incomingVersion;
            const { __v: _ignored, ...cloudState } = raw;
            void _ignored;
            stateRef.current = cloudState as GameState;
            rawDispatch({ type: 'SYNC_STATE', state: cloudState as GameState });
        }, (error) => {
            console.error("[Loricatus] Firestore hiba:", error);
        });
        return unsubscribe;
    }, [state.roomId]);

    // Compute-once dispatch: run the reducer a single time, apply that exact
    // result locally, and (in multiplayer) write that same result to Firestore.
    // This keeps randomness/timestamps identical on every client and prevents
    // the previous "reducer runs twice → local and cloud diverge" desync.
    const dispatch = useCallback<React.Dispatch<GameAction>>((action) => {
        const prev = stateRef.current;
        const nextState = gameReducer(prev, action);
        stateRef.current = nextState; // chain synchronous back-to-back dispatches
        rawDispatch({ type: 'SYNC_STATE', state: nextState });

        // SYNC_STATE is always an application of already-authoritative state (a
        // cloud snapshot or a local reset) — never echo it back to the cloud.
        if (action.type !== 'SYNC_STATE' && nextState.roomId) {
            const nextVersion = versionRef.current + 1;
            versionRef.current = nextVersion;
            setDoc(doc(db, 'games', nextState.roomId), { ...nextState, __v: nextVersion }).catch(e => {
                console.error("[Loricatus] Felhő szinkronizációs hiba:", e);
            });
        }
    }, []);

    // Auto-save state to LocalStorage
    useEffect(() => {
        if (state.phase !== 'setup' || state.roomId) {
            saveGame(state);
        }
    }, [state]);

    const value = useMemo(() => ({ state, dispatch, localUid }), [state, dispatch, localUid]);

    return (
        <GameContext.Provider value={value}>
            {children}
        </GameContext.Provider>
    );
}
