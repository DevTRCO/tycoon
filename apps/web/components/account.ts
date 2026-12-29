'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Account as DbAccount } from '@tycoon/db';
import { START_RATING, type Look } from '@tycoon/protocol';
import { en } from './strings';

/** The account as the API sends it; `rating` is absent on servers that predate ranked play. */
export type Account = DbAccount & { rating?: number; look?: Look };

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
        if (data?.refilled) setNote(en.noteRefilled);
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
      setNote(en.saveFailed);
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
    setNote(data.granted ? en.noteBonusGranted : en.noteBonusNotYet);
  }, []);

  /** Takes over values another call already brought back (chips after a purchase, the equipped look). */
  const patch = useCallback((values: Partial<Account>) => setAccount((now) => (now ? { ...now, ...values } : now)), []);

  return { account, note, setNote, busy, saveName, claimBonus, patch };
}

export type AccountState = ReturnType<typeof useAccount>;
