'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { parseStake } from '@tycoon/protocol';
import { Table } from '../../../components/Table';

function TableRoute() {
  const { id } = useParams<{ id: string }>();
  const query = useSearchParams();
  return (
    <Table
      tableId={id}
      visibility={query.get('v') === 'public' ? 'public' : 'private'}
      stake={parseStake(query.get('stake'))}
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
