'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { parseLevel, parseMode, parseRounds, parseStake, type Mode } from '@tycoon/protocol';
import { Table } from '../../../components/Table';

function TableRoute() {
  const { id } = useParams<{ id: string }>();
  const query = useSearchParams();
  // Links from before the modes existed carry `v=public` for matchmaking; a bare link is an invite to a friends room.
  const mode: Mode = query.has('mode') ? parseMode(query.get('mode')) : query.get('v') === 'public' ? 'ranked' : 'friends';
  return (
    <Table
      tableId={id}
      visibility={mode === 'ranked' ? 'public' : 'private'}
      stake={parseStake(query.get('stake'))}
      mode={mode}
      rounds={mode === 'ranked' ? 3 : parseRounds(query.get('rounds'))}
      level={parseLevel(query.get('level'))}
    />
  );
}

export default function TablePage() {
  return (
    <Suspense>
      <TableRoute />
    </Suspense>
  );
}
