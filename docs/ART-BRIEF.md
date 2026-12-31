# Art brief

Requirements for every picture in Tycoon. Written for an illustrator or an image-generation agent.
The slot list in `apps/web/public/art/README.md` is the short version. This file is the full brief.

## 1. What is needed

50 pictures in 7 groups. Each picture fills one named slot. The app shows a placeholder until the file exists.

| Group | Slots | Count |
| --- | --- | --- |
| Portraits | `avatar-default`, `avatar-1` to `avatar-6`, `bot-mika`, `bot-juno`, `bot-raban` | 10 |
| Rank emblems | `rank-1` to `rank-5` | 5 |
| Scenes | `hero-start`, `hero-ranked`, `hero-solo`, `hero-friends` | 4 |
| Banners | `banner-ranked`, `banner-solo`, `banner-friends`, `level-easy`, `level-normal`, `level-hard` | 6 |
| Card art | `card-wheel`, `deck-back-1` to `deck-back-4`, `deck-face-1`, `deck-face-2` | 7 |
| Table felts | `table-1` to `table-3` | 3 |
| Cutscenes | 15 slots starting with `cut-` | 15 |
| Total | | 50 |

The court cards, the ace and the joker are drawn in code and are not part of this brief.

## 2. Hard rules

1. Original work only. The game borrows rules from Daifugō, not the look of any other game.
   Do not imitate characters, costumes, logos, lettering, UI shapes or card art of an existing game, film or series.
2. No text, letters, numbers or signatures inside any picture. The app sets all type itself.
3. No real people, no brands, no flags, no religious or political symbols.
4. No real money, banknotes or currency signs. Chips are plain discs.
5. Nothing gory, sexual or cruel. The tone is a sly card table, not a crime scene.
6. No photo look, no 3D render look, no soft gradients, no glow, no lens blur.

## 3. Style

One sentence: tarot line art printed in two inks on rough paper.

**Palette, fixed. No other hues.**

| Name | Hex | Use |
| --- | --- | --- |
| Ink | `#0d0b14` | Lines, large dark areas |
| Red | `#e3122d` | The one accent. At most a third of any picture |
| Paper | `#f3efe6` | Light areas, highlights |
| Stone | `#d6cdbd` | Mid tone, flat fills, shadows on paper |

Tints of these four are allowed through halftone dots only. No grey, no brown, no skin tones. Skin is paper or stone.

**Line.** Hand-drawn ink line with a slight wobble. Two weights: a heavy contour and a thin inner line.
Lines end open in places. No perfectly smooth vector curves.

**Fill.** Flat spot colour, slightly off register against the line, like a cheap two-colour print.

**Shade.** Halftone dots or parallel hatching. Hard offset drop shadows in ink or red, cast down and to the right.

**Shape language.** Slanted edges, lozenges, wedges. Verticals lean about 8 degrees to the right.
Tarot furniture as ornament: laurel, eye, sun rays, small four-point stars, crowns, cups, swords, coins, wheels.

**Reference.** `design/karten-v3.png` in this repo shows the current card faces. Match their line and fill.

## 4. Technical delivery

| Item | Requirement |
| --- | --- |
| Format | WebP. Lossy quality about 82 for opaque pictures, lossless or quality 90 with alpha for transparent ones |
| File name | `<slot>.webp`, exactly as listed, lower case |
| Folder | `apps/web/public/art/` |
| Pixel size | Exactly as listed per slot |
| Colour | sRGB, 8 bit |
| Transparency | Only where the slot says so. Clean alpha edge, no white or black fringe, no baked shadow outside the subject |
| Weight | Scenes and opaque cutscenes at most 220 KB. Transparent cutscenes at most 180 KB. Banners at most 60 KB. Portraits at most 45 KB. Emblems at most 35 KB. Card backs at most 70 KB. Felts at most 160 KB |
| Sources | Keep layered or vector sources outside the repo. Only WebP files are committed |

The weight limits matter. The game runs on phones and every picture is loaded over mobile data.

**Switching a picture on.** Add the slot name to `ART_AVAILABLE` in `apps/web/components/art-manifest.ts`.
Nothing else changes. Commit the file and that line together, on branch `dev`.

## 5. Portraits

512x512, opaque, 10 pictures. Shown from 30 px in lists up to about 190 px at the table.

**Composition.** Bust, facing three quarters. Head in the upper two thirds, eyes on the upper third line.
Flat background in one palette colour with halftone. The silhouette must read at 30 px:
one strong shape per character, such as a hat, a hair shape, a collar or glasses.
At the table the bottom edge sits on a panel edge, so shoulders run out of the frame at the bottom.

**Set consistency.** All ten are one cast drawn by one hand. Same head size, same eye line, same line weight.
Vary age, gender, build and background colour so two neighbours never look alike.

The seven `avatar-*` pictures are the characters a player can be. All of them are free for everybody from the
start; the names are in the catalogue (`packages/protocol/src/meta.ts`). The three `bot-*` pictures belong to
the computer players only.

| Slot | Character |
| --- | --- |
| `avatar-default` | Tavin, a newcomer. Plain coat, cap, open face. Neutral on purpose. Paper background |
| `bot-mika` | The easy-going one. Loose scarf, half smile, a card tucked behind the ear. Stone background |
| `bot-juno` | The focused one. Sharp bob, round glasses, cards held close. Ink background |
| `bot-raban` | The merciless one. High collar, hooded eyes, a raven feather on the lapel. Red background |
| `avatar-1` | Emrik, the dealer. Waistcoat, sleeve garters, visor |
| `avatar-2` | Sarelle, the fortune teller. Headscarf, large earrings, one raised eyebrow |
| `avatar-3` | Brask, the dock worker. Flat cap, rolled collar, broad jaw |
| `avatar-4` | Odalie, the heiress. Fur collar, veil hat. Richer ornament |
| `avatar-5` | Fenno, the student. Messy hair, pencil behind the ear, loose tie |
| `avatar-6` | Ardwin, the old tycoon. Top hat, monocle, heavy moustache. The most ornament |

## 6. Rank emblems

512x512, transparent, 5 pictures. Shown from 20 px to about 156 px.

One family of badges that grows with the rank. Each is a lozenge-based crest seen from the front.
It must work as a flat silhouette at 20 px, so no fine detail carries meaning.
Each rank adds one element to the one before.

| Slot | Rank | Motif |
| --- | --- | --- |
| `rank-1` | Dishwasher | Plain lozenge with a plate and cloth. Ink and paper only, no red |
| `rank-2` | Merchant | Lozenge with a small scale. One red element |
| `rank-3` | Banker | Lozenge with a key, plus a laurel branch on each side |
| `rank-4` | Magnate | Lozenge with a tower or factory chimney, laurel, plus sun rays behind |
| `rank-5` | Tycoon | Lozenge with a crown, laurel, rays, plus a red ribbon below. The richest shape |

The app draws the stars below the emblem itself. Do not draw stars into the emblem.

## 7. Scenes

1920x1080, opaque, 4 pictures. Full-bleed backgrounds behind the menu.

**Safe area.** The app lays slanted panels over the picture. A red panel covers about the right third.
A dark corner covers the bottom left. The title plate covers the top left.
Put the subject in the left and centre, between 15 and 60 percent of the width and 25 to 75 percent of the height.
Let the outer areas run out in dark, quiet texture.
The picture drifts a few pixels with the pointer, so nothing important sits in the outer 3 percent.
On phones only a tall centre strip of about 40 percent of the width is visible. The subject must survive that crop.

**Tone.** Mostly ink. These sit behind light text, so overall brightness stays low and contrast in the outer areas stays soft.

| Slot | Content |
| --- | --- |
| `hero-start` | A card table in a back room, seen from above at an angle. A loose heap of cards in the middle, four pairs of hands at the edges, one hanging lamp. No faces |
| `hero-ranked` | A tournament hall. One table in a hard cone of light, rows of empty chairs fading into the dark, a banner shape without lettering |
| `hero-solo` | A single small table at night. A lantern, one chair pulled back, a deck and one card face down |
| `hero-friends` | A kitchen table from above at an angle. Four mismatched chairs, cards, cups, a bowl of snacks. Warmer and messier than the others |

## 8. Banners

640x480, opaque, 6 pictures. Small illustrations on the left of a slanted mode banner.

The window crops between 3:2 and 1:1 depending on screen size. Keep the motif inside the centre 60 percent.
One object, bold, readable at 120 px width. Flat background in one palette colour.

| Slot | Content |
| --- | --- |
| `banner-ranked` | A crown inside a laurel wreath |
| `banner-solo` | A lantern hanging over an empty chair |
| `banner-friends` | Two crossed keys |
| `level-easy` | A hand of cards held loosely and fanned wide, one card slipping out |
| `level-normal` | A hand of cards held in a tight neat fan |
| `level-hard` | A hand of cards held close to a chest, one eye looking over the top edge |

The three level pictures are one series. Same hand, same angle, rising tension.

## 9. Card art

**`card-wheel`, 420x510, transparent.** The motif of the special card "The Wheel".
It sits on a dark ink card face, so draw it in paper and red on transparent.
A wheel of fortune with eight spokes and a hub, seen from the front, with four small pointers outside the rim.
Fill the window to about 85 percent. No figures, no letters on the rim.

**Card backs, 504x804, opaque, 4 pictures.** A full card back including its border.
Point-symmetric, so the card looks the same upside down. Corners are rounded by the app at about 6 percent of the width,
so keep a plain border of at least 5 percent. Must read as a pattern at 30 px width, where it appears in opponents' fans.

| Slot | Name | Content |
| --- | --- | --- |
| `deck-back-1` | Eye | An eye in a lozenge at the centre, rays to the corners. Red ground, ink line. This is the default back |
| `deck-back-2` | Lozenge | An all-over lozenge grid, alternate fields in halftone. Ink ground, paper line |
| `deck-back-3` | Laurel | Two laurel wreaths mirrored top and bottom around a small sun. Paper ground, ink and red |
| `deck-back-4` | Midnight | A night sky of four-point stars around a crescent. Ink ground, sparse red. Season reward, so the finest ornament |

**Face set previews, 1200x800, opaque, 2 pictures.** A fan of five cards on a flat ground, showing what the set looks like.

| Slot | Name | Content |
| --- | --- | --- |
| `deck-face-1` | Tarot Black and Red | Five cards in the current style: an ace, a king, a queen, a jack, a joker. Match `design/karten-v3.png` |
| `deck-face-2` | Woodcut | The same five cards recut as rough woodcuts: thicker lines, visible gouge marks, heavier ink areas |

Index letters on these preview cards are the one exception to the no-text rule. Keep them small and in the corners.

## 10. Table felts

1600x900, opaque, 3 pictures. The surface the cards are played on.

A texture, not an illustration. Cards and labels sit on top, so contrast stays very low and nothing draws the eye.
A faint centre mark is allowed. The outer 10 percent may be cropped on any side.

| Slot | Name | Content |
| --- | --- | --- |
| `table-1` | Ink | Near-black cloth with a fine halftone weave and a faint lozenge at the centre. The default |
| `table-2` | Red Cloth | Deep red cloth, the same weave, a faint ink border line. Darker than the accent red so red cards still read |
| `table-3` | Paper | Paper-coloured surface with stone hatching and a faint ink compass rose. Light table: card edges must still separate from it |

## 11. Cutscenes

Short staged moments over the table, between half a second and 1.6 seconds long.
Each must read in a quarter of a second: one subject, one gesture, strong diagonal.

**Window.** The picture sits in a slanted window that cuts about 9 percent off the left and right edges.
A title plate covers the lower left quarter. Keep the subject in the upper centre and upper right.

**Transparent slots** are drawn on transparent and sit on a flat ink, red or paper plane with halftone.
Use ink, paper and stone for the subject and only small red details, because the plane behind may be red.

| Slot | Size | Alpha | Moment | Content |
| --- | --- | --- | --- | --- |
| `cut-match-start` | 1920x1080 | no | Match start | Four chairs pulled up to a table from above, a sealed deck in the middle |
| `cut-round-start` | 1920x1080 | no | Round 2 and 3 start | A fresh deck fanned in an arc across the felt |
| `cut-revolution` | 1920x1080 | yes | Revolution | A table flipping over, cards and chips thrown into the air |
| `cut-counter` | 1920x1080 | yes | Counter revolution | The same table landing back on its feet, cards falling into place. A pair with `cut-revolution` |
| `cut-eight-stop` | 1920x1080 | yes | 8 Stop | An open hand, palm out, stopping a flying card |
| `cut-wheel` | 1920x1080 | yes | The Wheel | The wheel of fortune from `card-wheel`, tilted, with speed lines |
| `cut-last-card` | 1920x480 | yes | Last card warning | A hand holding one card close, seen from behind. A wide strip shown at half opacity behind a band, so keep it simple and dark |
| `cut-finish` | 1920x1080 | yes | A player goes out | Two empty open hands above a stamp and an ink pad |
| `cut-bankrupt` | 1920x1080 | yes | Bankrupt | A crown toppled on its side, chips scattered around it |
| `cut-round-end` | 1920x1080 | no | Round end | A ladder with four rungs against a wall, a crown resting on the top rung |
| `cut-rank-up` | 1920x1080 | yes | Rank or star gained | Sun rays bursting from the centre left. The centre left stays empty, the app places the emblem there |
| `cut-rank-down` | 1920x1080 | yes | Rank or star lost | A cracked plate or plaque. The centre left stays empty for the emblem |
| `cut-victory` | 1920x1080 | no | Match won | A crown raised in one hand above the table, rays behind. The brightest picture of the set |
| `cut-defeat` | 1920x1080 | no | Match lost in last place | An empty chair pushed back, the lamp above switched off. The darkest picture |
| `cut-match-over` | 1920x1080 | no | Match over, place 2 or 3 | Two hands gathering the cards back into a deck. Neutral |

## 12. Prompt frame for image generation

Use one fixed style block for every picture so the set stays consistent. Change only the subject line.

```
STYLE: two-colour tarot print illustration, hand-drawn ink line with slight wobble,
heavy contour and thin inner lines, flat spot colour slightly off register,
halftone dot shading, hard offset drop shadow down and right,
slanted lozenge and wedge shapes, rough paper print texture.
PALETTE: only ink black #0d0b14, signal red #e3122d, paper #f3efe6, stone #d6cdbd.
No other colours.
SUBJECT: <content from the table>
COMPOSITION: <safe area and crop notes from the group>
EXCLUDE: text, letters, numbers, logos, signature, watermark, photo realism,
3D render, gradients, glow, blur, extra colours, real people.
```

Practical notes:

1. Generate at the next larger standard size, then crop and scale to the exact pixels.
2. Models drift in colour. Remap every result to the four palette colours before export. Halftone may mix them, nothing else.
3. For transparent slots, generate on a flat colour that does not occur in the subject, then cut out. Check the edge on ink, on red and on paper.
4. Portraits and emblems: make the whole set in one session from one reference so line weight and head size match.
5. Reject any result that contains letter-like marks. Models add them to cards, banners and coins.

## 13. Order of work

1. Portraits and rank emblems. They appear on every screen and at the table.
2. `card-wheel` and the four card backs. They are on the table in every match.
3. `hero-start` and the three mode banners. First impression.
4. The other scenes, level banners and felts.
5. Cutscenes, in this order: victory, defeat, match start, revolution, counter, the rest.
6. Face set previews.

## 14. Acceptance check

A picture is done when every line holds.

1. File name, pixel size and format match the slot.
2. Weight is under the limit for its group.
3. Only the four palette colours appear, checked with a colour picker.
4. No text or letter-like marks, apart from the corner indices on the two face set previews.
5. The subject sits inside the safe area of its group.
6. Transparent pictures show no fringe on ink, red or paper.
7. The picture still reads at its smallest display size: portraits at 30 px, emblems at 20 px, card backs at 30 px wide.
8. Checked in the running app at 390x844 and at 1280x800, with the slot name added to `ART_AVAILABLE`.
9. It sits next to the finished pictures of its group without looking like another artist's work.
