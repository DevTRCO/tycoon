# Artwork slots

Every illustration in the screens around the table is a slot. Until its artwork exists the app shows a
designed placeholder that names the slot and the size it needs.

**Adding art:** export the picture as WebP, save it here as `<slot>.webp`, and add the slot name to
`ART_AVAILABLE` in `apps/web/components/art-manifest.ts`. Nothing else changes. The specs below mirror
`apps/web/components/art-slots.ts`.

Full brief with composition, weight limits and prompt frame: `docs/ART-BRIEF.md`.

Style: ink black `#0d0b14`, one red `#e3122d`, paper `#f3efe6`, stone `#d6cdbd`; tarot-flavoured line art with
flat spot fills, halftone dots, hard offset shadows (see `design/karten-v3.png`). No lettering inside the art.

## Scenes (full-bleed background behind the frame)

Shown with `object-fit: cover` behind slanted colour planes: a red panel covers roughly the right third, a
dark corner the bottom left, the title plate the top left. Keep the subject in the left and centre and let the
edges run out quietly; the scene drifts a few pixels with the pointer, so leave about 3% bleed on every side.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `hero-start` | Card table in a back room, seen from above at an angle; loose heap of cards, four hands | 16:9 | 1920x1080 | no |
| `hero-ranked` | Tournament hall, one table in a spotlight | 16:9 | 1920x1080 | no |
| `hero-solo` | A single table at night, a lantern, one chair | 16:9 | 1920x1080 | no |
| `hero-friends` | Kitchen table, four chairs, cards and cups | 16:9 | 1920x1080 | no |

## Banner illustrations

Sit in the left third of a slanted banner and are cropped to a tall-ish window (about 3:2 to 1:1 depending on
the viewport). Keep the motif in the centre 60%.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `banner-ranked` | Crown in a laurel wreath | 4:3 | 640x480 | no |
| `banner-solo` | Lantern over an empty chair | 4:3 | 640x480 | no |
| `banner-friends` | Two crossed keys | 4:3 | 640x480 | no |
| `level-easy` | Bot round, relaxed | 4:3 | 640x480 | no |
| `level-normal` | Bot round, focused | 4:3 | 640x480 | no |
| `level-hard` | Bot round, merciless | 4:3 | 640x480 | no |

## Rank emblems

Shown from 20 px (HUD) up to about 156 px (matchmaking). Must read as a silhouette at small sizes. Until the
art exists the app draws the tier initial in a frame that gains corners per rank.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `rank-1` | Emblem Dishwasher | 1:1 | 512x512 | yes |
| `rank-2` | Emblem Merchant | 1:1 | 512x512 | yes |
| `rank-3` | Emblem Banker | 1:1 | 512x512 | yes |
| `rank-4` | Emblem Magnate | 1:1 | 512x512 | yes |
| `rank-5` | Emblem Tycoon | 1:1 | 512x512 | yes |

## Portraits

Square, shown from 30 px (leaderboard) to 84 px (profile) inside a thin frame. At the table every opponent
stands in a slanted segment of the top row with the same portrait shown large (36 px on phones, up to about
190 px on desktop), its bottom edge on the segment's bottom edge. Keep the head in the upper two thirds. `avatar-default` is used on the
start screen, in matchmaking, on room seats and in the leaderboard; bots get their own portrait.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `avatar-default` | Character Tavin, also the fallback portrait | 1:1 | 512x512 | no |
| `bot-mika` | Portrait of the bot Mika | 1:1 | 512x512 | no |
| `bot-juno` | Portrait of the bot Juno | 1:1 | 512x512 | no |
| `bot-raban` | Portrait of the bot Raban | 1:1 | 512x512 | no |
| `avatar-1` to `avatar-6` | Characters to pick from, free for everybody (start screen, character select, Collection) | 1:1 | 512x512 | no |

## Card motifs

Drawn inside the card face in a 140x170 window. `card-wheel` sits on the inverted (ink) face of the special
card "The Wheel", so draw it light on transparent. Until the art exists the card shows a line drawing.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `card-wheel` | Motif of the Wheel card: a wheel of fortune, eight spokes | 14:17 | 420x510 | yes |

## Deck and table cosmetics (Deck, Look, Shop)

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `deck-back-1` | Card back "Eye" (the current back) | 168:268 | 504x804 | no |
| `deck-back-2` | Card back "Lozenge" | 168:268 | 504x804 | no |
| `deck-back-3` | Card back "Laurel" | 168:268 | 504x804 | no |
| `deck-back-4` | Card back "Midnight" | 168:268 | 504x804 | no |
| `deck-face-1` | Preview of the face set "Tarot Black and Red": a fan of five cards | 3:2 | 1200x800 | no |
| `deck-face-2` | Preview of the face set "Woodcut": a fan of five cards | 3:2 | 1200x800 | no |
| `table-1` | Table felt "Ink" | 16:9 | 1600x900 | no |
| `table-2` | Table felt "Red Cloth" | 16:9 | 1600x900 | no |
| `table-3` | Table felt "Paper" | 16:9 | 1600x900 | no |

## Cutscenes

Short staged moments over the table (`apps/web/components/Cutscene.tsx`). The art sits in a slanted window
(a parallelogram, about 9% cut off each side) with a hard offset shadow. A title plate covers its lower left,
so keep the subject in the upper centre. Slots marked "yes" are drawn on transparent and sit on a flat ink,
red or paper plane. `cut-last-card` is a wide strip behind a warning band, shown at about half opacity.
Player portraits and rank emblems inside the scenes come from the portrait and emblem slots above.

| Slot | Scene | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- | --- |
| `cut-match-start` | Match start, 1.6 s | Four chairs pulled up to the table | 16:9 | 1920x1080 | no |
| `cut-round-start` | Round 2 and 3 start, 0.9 s | Fresh deck fanned on the felt | 16:9 | 1920x1080 | no |
| `cut-revolution` | Revolution, 0.9 s | The table flips, cards in the air | 16:9 | 1920x1080 | yes |
| `cut-counter` | Counter revolution, 0.9 s | The table lands back on its feet | 16:9 | 1920x1080 | yes |
| `cut-eight-stop` | 8 Stop, 0.5 s | An open hand stops a card | 16:9 | 1920x1080 | yes |
| `cut-wheel` | The Wheel, 0.5 s | Wheel of fortune, spinning | 16:9 | 1920x1080 | yes |
| `cut-last-card` | Last card band, 0.6 s | One card held close | 4:1 | 1920x480 | yes |
| `cut-finish` | A player goes out, 0.8 s | Empty hands, stamp and ink pad | 16:9 | 1920x1080 | yes |
| `cut-bankrupt` | Bankrupt, 0.8 s | Toppled crown, scattered chips | 16:9 | 1920x1080 | yes |
| `cut-round-end` | Round end, 1.2 s | Ladder with four rungs | 16:9 | 1920x1080 | no |
| `cut-rank-up` | Rank or star gained, 1.4 s | Rays behind the emblem, centre left free | 16:9 | 1920x1080 | yes |
| `cut-rank-down` | Rank or star lost, 1.4 s | Cracked plate behind the emblem, centre left free | 16:9 | 1920x1080 | yes |
| `cut-victory` | Match won, 1.6 s | Crown raised over the table | 16:9 | 1920x1080 | no |
| `cut-defeat` | Match lost in last place, 1.6 s | Empty chair, lights out | 16:9 | 1920x1080 | no |
| `cut-match-over` | Match over, place 2 or 3, 0.9 s | Cards gathered into a deck | 16:9 | 1920x1080 | no |
