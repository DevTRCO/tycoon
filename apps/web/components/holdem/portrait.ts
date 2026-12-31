import type { ArtSlot } from '../art-slots';
import { avatarSlot } from '../parts';

const BOT_SLOTS: Record<string, ArtSlot> = { Mika: 'bot-mika', Juno: 'bot-juno', Raban: 'bot-raban' };
const BOT_FACES: ArtSlot[] = ['bot-mika', 'bot-juno', 'bot-raban', 'avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6'];

/** The portrait of a seat: what a human has equipped, a computer player's own picture, or a stable pick for the rest. */
export function portraitOf(seat: { id: string; name: string; bot: boolean; look?: { avatar: string } }): ArtSlot {
  const own = avatarSlot(seat.look);
  if (own) return own;
  if (!seat.bot) return 'avatar-default';
  if (BOT_SLOTS[seat.name]) return BOT_SLOTS[seat.name]!;
  let h = 0;
  for (const ch of seat.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return BOT_FACES[h % BOT_FACES.length]!;
}
