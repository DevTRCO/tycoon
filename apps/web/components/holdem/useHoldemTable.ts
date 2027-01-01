'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlayerId } from '@tycoon/holdem';
import {
  EMOTES,
  holdemSettingsQuery,
  type Emote,
  type HoldemClientMessage,
  DEFAULT_HOLDEM_SETTINGS,
  type HoldemMode,
  type HoldemServerMessage,
  type HoldemTableSettings,
  type Look,
  type RejectReason,
  type Visibility,
} from '@tycoon/protocol';
import { WS_SERVER } from '../../lib/config';
import type { Connection } from '../useTable';

export type HoldemState = Extract<HoldemServerMessage, { type: 'state' }>;
export type HoldemLobby = Extract<HoldemServerMessage, { type: 'lobby' }>;

const ACTIVE_KEY = 'tycoon.activeHoldem';

/** The Hold'em table with a match this browser is part of, so the start page can offer the way back. */
export function activeHoldem(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function forgetActiveHoldem(id?: string): void {
  try {
    if (!id || window.localStorage.getItem(ACTIVE_KEY) === id) window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Nothing to forget.
  }
}

function remember(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    // Storage unavailable; the way back is then only the browser history.
  }
}

/** What a table is created with when this player is the first one there. */
export interface HoldemCreate {
  visibility: Visibility;
  mode: HoldemMode;
  /** Null when the link carried no options: the table decides (joining by code). */
  settings: HoldemTableSettings | null;
  /** DEV ONLY: play against the engine in this tab instead of a table server. Ignored in production builds. */
  mock?: { scene: string | null; name: string; look?: Look } | null;
}

const isState = (msg: HoldemServerMessage): msg is HoldemState =>
  msg.type === 'state' && !!msg.view && Array.isArray(msg.view.seats) && Array.isArray(msg.events) && Array.isArray(msg.seats);

export function useHoldemTable(tableId: string, create: HoldemCreate) {
  const [state, setState] = useState<HoldemState | null>(null);
  /** Every state message not yet played, in the order it arrived. The stage takes them out; `inboxKey` changes with each arrival. */
  const inbox = useRef<HoldemState[]>([]);
  const [inboxKey, setInboxKey] = useState(0);
  const [lobby, setLobby] = useState<HoldemLobby | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [needsName, setNeedsName] = useState(false);
  const [rejected, setRejected] = useState<RejectReason | null>(null);
  const [error, setError] = useState<{ key: number; code: string } | null>(null);
  const [emote, setEmote] = useState<{ key: number; from: PlayerId; emote: Emote } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const sender = useRef<((message: HoldemClientMessage) => void) | null>(null);
  const left = useRef(false);
  const { visibility, mode, settings, mock } = create;
  const mockScene = mock ? (mock.scene ?? '') : null;
  const mockName = mock?.name;
  const mockLook = mock?.look;

  useEffect(() => {
    let disposed = false;
    let done = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let counter = 0;
    let close: (() => void) | undefined;

    const handle = (msg: HoldemServerMessage) => {
      // Message types this client does not know (a newer server) are ignored, never treated as a state.
      if (disposed || !msg || typeof msg !== 'object') return;
      if (msg.type === 'emote') {
        if (typeof msg.from === 'string' && (EMOTES as readonly string[]).includes(msg.emote)) setEmote({ key: ++counter, from: msg.from, emote: msg.emote });
      } else if (msg.type === 'error') {
        setError({ key: ++counter, code: String(msg.code) });
      } else if (msg.type === 'rejected') {
        if (msg.reason === 'badTicket') return; // The ticket expired; reconnecting fetches a new one.
        done = true;
        forgetActiveHoldem(tableId);
        setRejected(msg.reason);
        close?.();
      } else if (msg.type === 'lobby') {
        if (!Array.isArray(msg.seats)) return;
        setLobby(msg);
        setState(null);
        inbox.current = [];
        setInboxKey((n) => n + 1);
        forgetActiveHoldem(tableId);
      } else if (isState(msg)) {
        setState(msg);
        inbox.current.push(msg);
        setInboxKey((n) => n + 1);
        setLobby(null);
        if (msg.view.phase === 'matchEnd') forgetActiveHoldem(tableId);
        else remember(tableId);
      }
    };

    const again = (ms: number) => {
      if (disposed || done || left.current) return;
      setConnection('closed');
      retry = setTimeout(connect, ms);
    };

    const connectMock = async () => {
      // The condition is a build-time constant: production bundles drop this block and the module behind it.
      if (process.env.NODE_ENV !== 'production') {
        const { createMock } = await import('./mock');
        if (disposed) return;
        const server = createMock(
          {
            tableId,
            mode,
            settings: settings ?? DEFAULT_HOLDEM_SETTINGS,
            scene: mockScene || null,
            you: { id: 'you', name: mockName || 'You', look: mockLook },
          },
          (message) => setTimeout(() => handle(message), 0),
        );
        sender.current = server.send;
        close = server.close;
        setConnection('open');
      }
    };

    const connect = async () => {
      let ticket: string;
      try {
        const response = await fetch(`/api/ticket?table=${encodeURIComponent(tableId)}`);
        if (disposed) return;
        if (response.status === 401) {
          done = true;
          setNeedsName(true);
          return;
        }
        if (!response.ok) throw new Error(String(response.status));
        ticket = ((await response.json()) as { ticket: string }).ticket;
      } catch {
        return again(2500);
      }
      if (disposed) return;

      const query = new URLSearchParams({ ticket, v: visibility, mode, ...(settings ? holdemSettingsQuery(settings) : {}) });
      const ws = new WebSocket(`${WS_SERVER}/holdem/${encodeURIComponent(tableId)}?${query}`);
      sender.current = (message) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
      };
      close = () => ws.close();
      ws.onopen = () => setConnection('open');
      ws.onmessage = (message) => {
        try {
          handle(JSON.parse(String(message.data)) as HoldemServerMessage);
        } catch {
          // Not JSON: not for this client.
        }
      };
      ws.onclose = () => again(1500);
    };

    if (process.env.NODE_ENV !== 'production' && mockScene !== null) void connectMock();
    else void connect();

    return () => {
      disposed = true;
      clearTimeout(retry);
      sender.current = null;
      close?.();
    };
  }, [tableId, visibility, mode, settings, mockScene, mockName, mockLook, attempt]);

  const send = useCallback((message: HoldemClientMessage) => sender.current?.(message), []);

  /** Give up the seat for good and stop reconnecting. */
  const leave = useCallback(() => {
    left.current = true;
    send({ type: 'leave' });
    forgetActiveHoldem(tableId);
  }, [send, tableId]);

  /** Call after the guest session was created to try again. */
  const rejoin = useCallback(() => {
    setNeedsName(false);
    setRejected(null);
    setConnection('connecting');
    setAttempt((n) => n + 1);
  }, []);

  return { state, inbox, inboxKey, lobby, connection, needsName, rejected, error, emote, send, rejoin, leave };
}
