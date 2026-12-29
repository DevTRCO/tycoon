# Artwork slots

Every illustration in the screens around the table is a slot. Until its artwork exists the app shows a
designed placeholder that names the slot and the size it needs.

**Adding art:** export the picture as WebP, save it here as `<slot>.webp`, and add the slot name to
`ART_AVAILABLE` in `apps/web/components/art-manifest.ts`. Nothing else changes. The specs below mirror
`apps/web/components/art-slots.ts`.

Style: ink black `#0d0b14`, one red `#e3122d`, paper `#f3efe6`, stone `#d6cdbd`; tarot-flavoured line art with
flat spot fills, halftone dots, hard offset shadows (see `design/karten-v3.png`). No lettering inside the art.

## Scenes (full-bleed background behind the frame)

Shown with `object-fit: cover` behind slanted colour planes: a red panel covers roughly the right third, a
dark corner the bottom left, the title plate the top left. Keep the subject in the left and centre and let the
edges run out quietly; the scene drifts a few pixels with the pointer, so leave about 3 % bleed on every side.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `hero-start` | Card table in a back room, seen from above at an angle; loose heap of cards, four hands | 16:9 | 1920×1080 | no |
| `hero-ranked` | Tournament hall, one table in a spotlight | 16:9 | 1920×1080 | no |
| `hero-solo` | A single table at night, a lantern, one chair | 16:9 | 1920×1080 | no |
| `hero-friends` | Kitchen table, four chairs, cards and cups | 16:9 | 1920×1080 | no |

## Banner illustrations

Sit in the left third of a slanted banner and are cropped to a tall-ish window (about 3:2 to 1:1 depending on
the viewport). Keep the motif in the centre 60 %.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `banner-ranked` | Crown in a laurel wreath | 4:3 | 640×480 | no |
| `banner-solo` | Lantern over an empty chair | 4:3 | 640×480 | no |
| `banner-friends` | Two crossed keys | 4:3 | 640×480 | no |
| `level-easy` | Bot round, relaxed ("Locker") | 4:3 | 640×480 | no |
| `level-normal` | Bot round, focused ("Ernst") | 4:3 | 640×480 | no |
| `level-hard` | Bot round, merciless ("Gnadenlos") | 4:3 | 640×480 | no |

## Rank emblems

Shown from 20 px (HUD) up to about 156 px (matchmaking). Must read as a silhouette at small sizes. Until the
art exists the app draws the tier initial in a frame that gains corners per rank.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `rank-1` | Emblem Tellerwäscher | 1:1 | 512×512 | yes |
| `rank-2` | Emblem Händler | 1:1 | 512×512 | yes |
| `rank-3` | Emblem Bankier | 1:1 | 512×512 | yes |
| `rank-4` | Emblem Magnat | 1:1 | 512×512 | yes |
| `rank-5` | Emblem Tycoon | 1:1 | 512×512 | yes |

## Portraits

Square, shown from 30 px (leaderboard) to 84 px (profile) inside a thin frame. At the table every opponent
stands in a slanted segment of the top row with the same portrait shown large (36 px on phones, up to about
190 px on desktop), its bottom edge on the segment's bottom edge. Keep the head in the upper two thirds. `avatar-default` is used on the
start screen, in matchmaking, on room seats and in the leaderboard; bots get their own portrait.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `avatar-default` | Default player portrait | 1:1 | 512×512 | no |
| `bot-mika` | Portrait of the bot Mika | 1:1 | 512×512 | no |
| `bot-juno` | Portrait of the bot Juno | 1:1 | 512×512 | no |
| `bot-raban` | Portrait of the bot Raban | 1:1 | 512×512 | no |
| `avatar-1` … `avatar-6` | Selectable portraits (Look, Tausch) | 1:1 | 512×512 | no |

## Card motifs

Drawn inside the card face in a 140×170 window. `card-wheel` sits on the inverted (ink) face of the special
card "The Wheel", so draw it light on transparent. Until the art exists the card shows a line drawing.

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `card-wheel` | Motif of the Wheel card: a wheel of fortune, eight spokes | 14:17 | 420×510 | yes |

## Deck and table cosmetics (Deck, Look, Tausch)

| Slot | Content | Ratio | Pixels | Transparency |
| --- | --- | --- | --- | --- |
| `deck-back-1` | Card back "Auge" (the current back) | 168:268 | 504×804 | no |
| `deck-back-2` | Card back "Raute" | 168:268 | 504×804 | no |
| `deck-back-3` | Card back "Lorbeer" | 168:268 | 504×804 | no |
| `deck-back-4` | Card back "Mitternacht" | 168:268 | 504×804 | no |
| `deck-face-1` | Preview of the face set "Tarot Schwarz-Rot": a fan of five cards | 3:2 | 1200×800 | no |
| `deck-face-2` | Preview of the face set "Holzschnitt": a fan of five cards | 3:2 | 1200×800 | no |
| `table-1` | Table felt "Tinte" | 16:9 | 1600×900 | no |
| `table-2` | Table felt "Rotes Tuch" | 16:9 | 1600×900 | no |
| `table-3` | Table felt "Papier" | 16:9 | 1600×900 | no |
