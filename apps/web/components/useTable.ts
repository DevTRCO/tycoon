'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameEvent, PlayerId } from '@tycoon/engine';
import type { ClientMessage, RejectReason, ServerMessage, Stake, Visibility } from '@tycoon/protocol';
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

export function useTable(tableId: string, create: { visibility: Visibility; stake: Stake }) {
  const [state, setState] = useState<TableState | null>(null);
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [needsName, setNeedsName] = useState(false);
  const [rejected, setRejected] = useState<RejectReason | null>(null);
  const [passed, setPassed] = useState<PlayerId[]>([]);
  const [events, setEvents] = useState<{ key: number; list: GameEvent[] }>({ key: 0, list: [] });
  const [error, setError] = useState<{ key: number; code: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const socket = useRef<WebSocket | null>(null);
  const { visibility, stake } = create;

  useEffect(() => {
    let disposed = false;
    let done = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let counter = 0;

    const again = (ms: number) => {
      if (disposed || done) return;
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

      const url = `${WS_SERVER}/table/${encodeURIComponent(tableId)}?ticket=${ticket}&v=${visibility}&stake=${stake}`;
      const ws = new WebSocket(url);
      socket.current = ws;
      ws.onopen = () => setConnection('open');
      ws.onmessage = (message) => {
        const msg = JSON.parse(String(message.data)) as ServerMessage;
        if (msg.type === 'error') {
          setError({ key: ++counter, code: msg.code });
        } else if (msg.type === 'rejected') {
          if (msg.reason === 'badTicket') return; // The ticket expired; reconnecting fetches a new one.
          done = true;
          setRejected(msg.reason);
          ws.close();
        } else if (msg.type === 'lobby') {
          setLobby(msg);
          setState(null);
          setPassed([]);
        } else {
          setState(msg);
          setLobby(null);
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
  }, [tableId, visibility, stake, attempt]);

  const send = useCallback((message: ClientMessage) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);

  /** Call after the guest session was created to try again. */
  const rejoin = useCallback(() => {
    setNeedsName(false);
    setRejected(null);
    setConnection('connecting');
    setAttempt((n) => n + 1);
  }, []);

  return { state, lobby, connection, needsName, rejected, passed, events, error, send, rejoin };
}
