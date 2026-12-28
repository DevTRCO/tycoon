'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameEvent, PlayerId } from '@tycoon/engine';
import type { ClientMessage, ServerMessage } from '../../table-server/src/protocol';

export type TableState = Extract<ServerMessage, { type: 'state' }>;
export type Connection = 'connecting' | 'open' | 'closed';

const SERVER = process.env.NEXT_PUBLIC_TABLE_SERVER ?? 'ws://localhost:8787';

function playerId(): string {
  let id = localStorage.getItem('tycoon.pid');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('tycoon.pid', id);
  }
  return id;
}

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

export function useTable(tableId: string) {
  const [state, setState] = useState<TableState | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [passed, setPassed] = useState<PlayerId[]>([]);
  const [events, setEvents] = useState<{ key: number; list: GameEvent[] }>({ key: 0, list: [] });
  const [error, setError] = useState<{ key: number; code: string } | null>(null);
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let counter = 0;

    const connect = () => {
      const name = localStorage.getItem('tycoon.name') ?? 'Gast';
      const url = `${SERVER}/table/${encodeURIComponent(tableId)}?pid=${playerId()}&name=${encodeURIComponent(name)}`;
      const ws = new WebSocket(url);
      socket.current = ws;
      ws.onopen = () => setConnection('open');
      ws.onmessage = (message) => {
        const msg = JSON.parse(String(message.data)) as ServerMessage;
        if (msg.type === 'error') {
          setError({ key: ++counter, code: msg.code });
          return;
        }
        setState(msg);
        // A fresh connection starts without events; nobody has visibly passed then.
        setPassed((prev) => (msg.events.length ? nextPassed(prev, msg.events) : prev));
        if (msg.events.length) setEvents({ key: ++counter, list: msg.events });
      };
      ws.onclose = () => {
        if (disposed) return;
        setConnection('closed');
        retry = setTimeout(connect, 1500);
      };
    };
    connect();

    return () => {
      disposed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [tableId]);

  const send = useCallback((message: ClientMessage) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);

  return { state, connection, passed, events, error, send };
}
