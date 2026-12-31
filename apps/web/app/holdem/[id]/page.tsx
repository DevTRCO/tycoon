'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { parseHoldemMode, parseHoldemSettings, RANKED_HOLDEM_SETTINGS, type HoldemMode } from '@tycoon/protocol';
import { HoldemTable } from '../../../components/holdem/HoldemTable';

/** DEV ONLY switch for the in-tab mock table; a build-time constant, so production never asks for it. */
const DEV = process.env.NODE_ENV !== 'production';

function HoldemRoute() {
  const { id } = useParams<{ id: string }>();
  const query = useSearchParams();
  // A bare link is an invite to a friends room; its options come from the table itself.
  const mode: HoldemMode = query.has('mode') ? parseHoldemMode(query.get('mode')) : 'friends';
  const key = query.toString();
  const mockOn = DEV && (query.get('mock') === '1' || process.env.NEXT_PUBLIC_HOLDEM_MOCK === '1');
  const settings = useMemo(
    // Ranked tables are all alike; only the dev mock lets a link override them.
    () => (mode === 'ranked' && !mockOn ? RANKED_HOLDEM_SETTINGS : query.has('mode') ? parseHoldemSettings(query) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, key, mockOn],
  );
  const scene = query.get('scene');
  const mock = useMemo(() => (mockOn ? { scene } : null), [mockOn, scene]);
  return <HoldemTable tableId={id} visibility={mode === 'ranked' ? 'public' : 'private'} mode={mode} settings={settings} mock={mock} />;
}

export default function HoldemPage() {
  return (
    <Suspense>
      <HoldemRoute />
    </Suspense>
  );
}
