export const WS_SERVER = process.env.NEXT_PUBLIC_TABLE_SERVER ?? 'ws://localhost:8787';
export const HTTP_SERVER = WS_SERVER.replace(/^ws/, 'http');

export const chips = (n: number) => n.toLocaleString('de-DE');
