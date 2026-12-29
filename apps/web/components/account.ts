'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Account as DbAccount } from '@tycoon/db';
import { START_RATING } from '@tycoon/protocol';

/** The account as the API sends it; `rating` is absent on servers that predate ranked play. */
export type Account = DbAccount & { rating?: number };

interface SessionResponse {
  account: Account;
  refilled: boolean;
}

export const ratingOf = (account: { rating?: number } | null | undefined) => account?.rating ?? START_RATING;

/** undefined = still loading, null = no session yet. */
export function useAccount() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    fetch('/api/session')
      .then((r) => (r.ok ? (r.json() as Promise<SessionResponse>) : null))
      .then((data) => {
        if (gone) return;
        setAccount(data?.account ?? null);
        if (data?.refilled) setNote('Du warst pleite. Wir haben dein Konto kostenlos aufgefüllt.');
      })
      .catch(() => !gone && setAccount(null));
    return () => {
      gone = true;
    };
  }, []);

  const saveName = useCallback(async (name: string): Promise<boolean> => {
    setBusy(true);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    setBusy(false);
    if (!response?.ok) {
      setNote('Das hat nicht geklappt. Bitte noch einmal versuchen.');
      return false;
    }
    const data = (await response.json()) as SessionResponse;
    setAccount(data.account);
    setNote(null);
    return true;
  }, []);

  const claimBonus = useCallback(async () => {
    const response = await fetch('/api/bonus', { method: 'POST' }).catch(() => null);
    if (!response?.ok) return;
    const data = (await response.json()) as { granted: boolean; account: Account };
    setAccount(data.account);
    setNote(data.granted ? 'Tagesbonus gutgeschrieben.' : 'Der Tagesbonus ist noch nicht wieder verfügbar.');
  }, []);

  return { account, note, setNote, busy, saveName, claimBonus };
}

export type AccountState = ReturnType<typeof useAccount>;
