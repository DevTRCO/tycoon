'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameEvent, PlayerId } from '@tycoon/engine';
import type { BotLevel, ClientMessage, Emote, Mode, RejectReason, Rounds, ServerMessage, Stake, Visibility } from '@tycoon/protocol';
import { EMOTES } from '@tycoon/protocol';
import { WS_SERVER } from '../lib/config';

export type TableState = Extract<ServerMessage, { type: 'state' }>;
export type LobbyState = Extract<ServerMessage, { type: 'lobby' }>;
export type Connection = 'connecting' | 'open' | 'closed';

/** Tracks who passed in the current trick, derived from the event stream. */
function nextPassed(prev: PlayerId[], events: GameEvent[]): PlayerId[] {
  let passed = prev;
  for (const event of events) {
    if (event.type === 'passed') passed = [...passed, event.player];
    else if (event.type === 'played') passed = passed.filter((p) => p !== event.player);
    else if (event.type === 'trickCleared' || event.type === 'playStarted' || event.type === 'roundEnded') passed = [];
  }
  return passed;
}

const ACTIVE_KEY = 'tycoon.activeTable';

/** The table with a match this browser is part of, so the start page can offer the way back. */
export function activeTable(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function rememberActiveTable(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    // Storage unavailable; the way back is then only the browser history.
  }
}

export function forgetActiveTable(id?: string): void {
  try {
    if (!id || window.localStorage.getItem(ACTIVE_KEY) === id) window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Nothing to forget.
  }
}

/** What a table is created with when this player is the first one there. */
export interface CreateParams {
  visibility: Visibility;
  stake: Stake;
  mode?: Mode;
  rounds?: Rounds;
  level?: BotLevel;
}

export function useTable(tableId: string, create: CreateParams) {
  const [state, setState] = useState<TableState | null>(null);
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [needsName, setNeedsName] = useState(false);
  const [rejected, setRejected] = useState<RejectReason | null>(null);
  const [passed, setPassed] = useState<PlayerId[]>([]);
  const [events, setEvents] = useState<{ key: number; list: GameEvent[] }>({ key: 0, list: [] });
  const [error, setError] = useState<{ key: number; code: string } | null>(null);
  /** Latest reaction somebody sent; `key` changes with every one. */
  const [emote, setEmote] = useState<{ key: number; from: PlayerId; emote: Emote } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const socket = useRef<WebSocket | null>(null);
  const left = useRef(false);
  const { visibility, stake, mode, rounds, level } = create;

  useEffect(() => {
    let disposed = false;
    let done = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let counter = 0;

    const again = (ms: number) => {
      if (disposed || done || left.current) return;
      setConnection('closed');
      retry = setTimeout(connect, ms);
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

      const extra = `${mode ? `&mode=${mode}` : ''}${rounds ? `&rounds=${rounds}` : ''}${level ? `&level=${level}` : ''}`;
      const url = `${WS_SERVER}/table/${encodeURIComponent(tableId)}?ticket=${ticket}&v=${visibility}&stake=${stake}${extra}`;
      const ws = new WebSocket(url);
      socket.current = ws;
      ws.onopen = () => setConnection('open');
      ws.onmessage = (message) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(message.data)) as ServerMessage;
        } catch {
          return;
        }
        // Message types this client does not know (a newer server) are ignored, never treated as a state.
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'emote') {
          if (typeof msg.from === 'string' && (EMOTES as readonly string[]).includes(msg.emote)) setEmote({ key: ++counter, from: msg.from, emote: msg.emote });
        } else if (msg.type === 'error') {
          setError({ key: ++counter, code: msg.code });
        } else if (msg.type === 'rejected') {
          if (msg.reason === 'badTicket') return; // The ticket expired; reconnecting fetches a new one.
          done = true;
          forgetActiveTable(tableId);
          setRejected(msg.reason);
          ws.close();
        } else if (msg.type === 'lobby') {
          setLobby(msg);
          setState(null);
          // No match here (any more): nothing to come back to.
          forgetActiveTable(tableId);
          setPassed([]);
        } else if (msg.type === 'state') {
          setState(msg);
          setLobby(null);
          if (msg.view.phase === 'matchEnd') forgetActiveTable(tableId);
          else rememberActiveTable(tableId);
          setPassed((prev) => (msg.events.length ? nextPassed(prev, msg.events) : prev));
          if (msg.events.length) setEvents({ key: ++counter, list: msg.events });
        }
      };
      ws.onclose = () => again(1500);
    };
    void connect();

    return () => {
      disposed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [tableId, visibility, stake, mode, rounds, level, attempt]);

  const send = useCallback((message: ClientMessage) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);

  /** Give up the seat for good and stop reconnecting. */
  const leave = useCallback(() => {
    left.current = true;
    send({ type: 'leave' });
  }, [send]);

  /** Call after the guest session was created to try again. */
  const rejoin = useCallback(() => {
    setNeedsName(false);
    setRejected(null);
    setConnection('connecting');
    setAttempt((n) => n + 1);
  }, []);

  return { state, lobby, connection, needsName, rejected, passed, events, error, emote, send, rejoin, leave };
}
