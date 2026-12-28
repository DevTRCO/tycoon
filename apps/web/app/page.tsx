'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

export default function Home() {
  const router = useRouter();
  const [name, setName] = useState('');

  useEffect(() => {
    setName(localStorage.getItem('tycoon.name') ?? '');
  }, []);

  function start(event: FormEvent) {
    event.preventDefault();
    localStorage.setItem('tycoon.name', name.trim() || 'Gast');
    router.push(`/tisch/${crypto.randomUUID().slice(0, 8)}`);
  }

  return (
    <main className="stage home">
      <h1 className="logo">Tycoon</h1>
      <p className="tagline">Werde alle Karten los. Steig auf. Bleib oben.</p>
      <form onSubmit={start} className="start">
        <label htmlFor="name">Dein Name</label>
        <input
          id="name"
          value={name}
          maxLength={16}
          placeholder="Gast"
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn primary" type="submit">
          Gegen Bots spielen
        </button>
      </form>
    </main>
  );
}
