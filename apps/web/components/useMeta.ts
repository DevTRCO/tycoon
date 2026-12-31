'use client';

import { useCallback, useEffect, useState } from 'react';
import type { MetaClaimRequest, MetaError, MetaView } from '@tycoon/protocol';
import { getJson, type AccountState } from './account';
import { en } from './strings';

const ERRORS: Record<MetaError, string> = {
  forbidden: en.metaErrForbidden,
  noSession: en.metaErrNoSession,
  badRequest: en.metaErrBadRequest,
  notFound: en.metaErrNotFound,
  notDone: en.metaErrNotDone,
  notReached: en.metaErrNotReached,
  claimed: en.metaErrClaimed,
  owned: en.metaErrOwned,
  notOwned: en.metaErrNotOwned,
  tooPoor: en.metaErrTooPoor,
  seasonOnly: en.metaErrSeasonOnly,
};

/** Text for an error code of the meta API; anything unknown reads as a failed request. */
export const metaError = (code: unknown): string => ERRORS[code as MetaError] ?? en.metaErrOther;

/**
 * Goals, season, inventory and shop of the signed-in player. undefined = loading, null = could not load.
 * Every action shows as `pending` until the server answers with the whole updated view; chips and the
 * equipped look are handed on to the account so the HUD follows.
 */
export function useMeta(acc: AccountState) {
  const [meta, setMeta] = useState<MetaView | null | undefined>(undefined);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { patch } = acc;

  const take = useCallback(
    (view: MetaView) => {
      setMeta(view);
      const { avatar, cardBack, table } = view.inventory.equipped;
      patch({ chips: view.chips, look: { avatar, cardBack, table } });
    },
    [patch],
  );

  const [signedOut, setSignedOut] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let gone = false;
    void getJson<MetaView>('/api/meta').then(({ status, data }) => {
      if (gone) return;
      setSignedOut(status === 401);
      if (data) take(data);
      else setMeta(null);
    });
    return () => {
      gone = true;
    };
  }, [take, round]);
  // The character can also change from the HUD; then the view here is behind and is fetched again.
  const worn = acc.account?.look?.avatar;
  const shown = meta?.inventory.equipped.avatar;
  useEffect(() => {
    if (worn && shown && worn !== shown) setRound((n) => n + 1);
  }, [worn, shown]);
  /** Loads again without leaving the page. */
  const reload = useCallback(() => {
    setMeta(undefined);
    setRound((n) => n + 1);
  }, []);

  const post = useCallback(
    async (path: string, body: unknown, key: string): Promise<boolean> => {
      setPending(key);
      setError(null);
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
      const data = response ? ((await response.json().catch(() => null)) as (MetaView & { error?: string }) | null) : null;
      setPending(null);
      if (!response?.ok || !data || data.error) {
        setError(metaError(data?.error));
        return false;
      }
      take(data);
      return true;
    },
    [take],
  );

  const claim = useCallback((request: MetaClaimRequest) => post('/api/meta/claim', request, request.kind === 'goal' ? request.id : `step-${request.index}`), [post]);
  const buy = useCallback((id: string) => post('/api/meta/buy', { id }, id), [post]);
  const equip = useCallback((id: string) => post('/api/meta/equip', { id }, id), [post]);

  return { meta, pending, error, setError, claim, buy, equip, reload, signedOut };
}

export type MetaState = ReturnType<typeof useMeta>;
