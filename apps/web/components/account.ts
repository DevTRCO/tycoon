'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Account as DbAccount } from '@tycoon/db';
import { START_RATING, type Look, type MetaView } from '@tycoon/protocol';
import { en } from './strings';

/** The account as the API sends it; `rating` is absent on servers that predate ranked play. */
export type Account = DbAccount & { rating?: number; look?: Look };

interface SessionResponse {
  account: Account;
}

/**
 * GET with two more tries on a network error or a server error, so one dropped
 * connection does not show as a failure. 4xx answers are final.
 */
export async function getJson<T>(url: string): Promise<{ status: number; data: T | null }> {
  let status = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 400 * attempt));
    const response = await fetch(url, { cache: 'no-store' }).catch(() => null);
    status = response?.status ?? 0;
    if (response?.ok) return { status, data: (await response.json().catch(() => null)) as T | null };
    // A 4xx with a JSON body is the app's own answer and final; anything else came from the host and may pass on a retry.
    if (status >= 400 && status < 500 && response?.headers.get('content-type')?.includes('json')) break;
  }
  return { status, data: null };
}

export const ratingOf = (account: { rating?: number } | null | undefined) => account?.rating ?? START_RATING;

/** undefined = still loading, null = no session yet. */
export function useAccount() {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    void getJson<SessionResponse>('/api/session').then(({ data }) => {
      if (gone) return;
      setAccount(data?.account ?? null);
    });
    return () => {
      gone = true;
    };
  }, []);

  /** Saves the name; with `avatar` the player also becomes that character (the first visit does both in one step). */
  const saveName = useCallback(async (name: string, avatar?: string): Promise<boolean> => {
    setBusy(true);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(avatar ? { name, avatar } : { name }),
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

  /** Becomes another character. Every character is free, so this only fails when the request does. */
  const saveCharacter = useCallback(async (id: string): Promise<boolean> => {
    setBusy(true);
    const response = await fetch('/api/meta/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }).catch(() => null);
    const view = response?.ok ? ((await response.json().catch(() => null)) as MetaView | null) : null;
    setBusy(false);
    if (!view?.inventory) return false;
    const { avatar, cardBack, table } = view.inventory.equipped;
    setAccount((now) => (now ? { ...now, chips: view.chips, look: { avatar, cardBack, table } } : now));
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

  return { account, note, setNote, busy, saveName, saveCharacter, claimBonus, patch };
}

export type AccountState = ReturnType<typeof useAccount>;
