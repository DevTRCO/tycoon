'use client';

import { useParams } from 'next/navigation';
import { Table } from '../../../components/Table';

export default function TablePage() {
  const { id } = useParams<{ id: string }>();
  return <Table tableId={id} />;
}
