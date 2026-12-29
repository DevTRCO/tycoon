'use client';

import { tierFor } from '@tycoon/protocol';
import { useAccount } from '../../components/account';
import { Frame, Hud, useGo } from '../../components/Frame';
import { RankBadge, Stars } from '../../components/parts';

const ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'Joker'];
const TIER_STARTS = [700, 1000, 1300, 1600, 1900];

export default function Rules() {
  const acc = useAccount();
  const { out, go } = useGo('rules');
  return (
    <Frame
      screen="rules"
      variant="doc"
      title="Regeln"
      strap="Tycoon (Daifugō) – so wird hier gespielt"
      back="/"
      help={false}
      nav={go}
      out={out}
      hud={<Hud acc={acc} bonus={false} />}
      main={
        <article className="f-rules">
          <section className="wide">
            <h2>Das Ziel</h2>
            <p>
              Vier Spieler, 54 Karten (mit zwei Jokern), alle werden ausgeteilt. Wer seine Karten zuerst los ist, wird
              Tycoon. Wer zuletzt noch Karten hält, ist der Bettler.
            </p>
            <div className="f-order" role="img" aria-label="Kartenstärke von schwach nach stark: 3, 4, 5, 6, 7, 8, 9, 10, Bube, Dame, König, Ass, 2, Joker">
              <span className="cap">schwach</span>
              {ORDER.map((label) => (
                <b key={label} className={label === 'Joker' ? 'jk' : label === '8' ? 'hot' : ''}>
                  {label}
                </b>
              ))}
              <span className="cap">stark</span>
            </div>
            <p className="small">Die Farben spielen keine Rolle – mit einer Ausnahme: der Pik 3.</p>
          </section>

          <section>
            <h2>Legen und passen</h2>
            <ul>
              <li>Wer eröffnet, legt eine Einzelkarte, ein Paar, einen Drilling oder einen Vierling – immer Karten desselben Werts.</li>
              <li>Alle anderen müssen dieselbe Anzahl Karten legen, und zwar mit höherem Wert. Oder passen.</li>
              <li>Passen sperrt dich nicht aus: Kommt der Stich wieder zu dir, darfst du erneut legen.</li>
              <li>Passen alle anderen nacheinander, ist der Stich vorbei. Wer zuletzt gelegt hat, eröffnet den nächsten.</li>
              <li>Wer eröffnet, darf nicht passen. Für jeden Zug hast du 30 Sekunden.</li>
              <li>Die allererste Runde eröffnet, wer die Karo 3 hält. Danach eröffnet immer der Bettler der Vorrunde.</li>
            </ul>
          </section>

          <section>
            <h2>Sonderkarten</h2>
            <dl>
              <dt>Joker</dt>
              <dd>Als Einzelkarte die höchste Karte. In Paaren, Drillingen und Vierlingen ersetzt er jede andere Karte.</dd>
              <dt>Pik 3</dt>
              <dd>Schlägt einen einzelnen Joker – und beendet den Stich sofort. Du eröffnest neu.</dd>
              <dt>8-Stopp</dt>
              <dd>Wer Achten legt (einzeln oder als Satz), beendet den Stich sofort und eröffnet den nächsten.</dd>
              <dt>Revolution</dt>
              <dd>
                Ein Vierling dreht die Stärke für den Rest der Runde um: Die 3 ist dann die höchste Karte, die 2 die
                niedrigste. Der Joker bleibt ganz oben. Ein weiterer Vierling dreht alles zurück.
              </dd>
            </dl>
          </section>

          <section>
            <h2>Titel und Kartentausch</h2>
            <p>Nach jeder Runde gibt es Titel nach der Reihenfolge, in der die Spieler fertig wurden:</p>
            <ol className="f-titles">
              <li>
                <b>Tycoon</b>
                <span>3 Punkte</span>
              </li>
              <li>
                <b>Reich</b>
                <span>2 Punkte</span>
              </li>
              <li>
                <b>Arm</b>
                <span>1 Punkt</span>
              </li>
              <li>
                <b>Bettler</b>
                <span>0 Punkte</span>
              </li>
            </ol>
            <p>Vor der nächsten Runde wird getauscht:</p>
            <ul>
              <li>Der Bettler gibt automatisch seine zwei stärksten Karten an den Tycoon, der Arme seine stärkste an den Reichen.</li>
              <li>Tycoon und Reicher geben dafür zwei beziehungsweise eine Karte ihrer Wahl zurück.</li>
            </ul>
          </section>

          <section>
            <h2>Match und Chips</h2>
            <ul>
              <li>Ein Match geht über 1 oder 3 Runden. Am Ende zählt die Summe der Punkte; bei Gleichstand entscheidet die letzte Runde.</li>
              <li>Jeder zahlt den Einsatz (100, 1.000 oder 10.000 Chips) in den Topf.</li>
              <li>
                Der Topf wird nach Endstand verteilt: <b>55 %</b> für Platz 1, <b>30 %</b> für Platz 2, <b>15 %</b> für
                Platz 3, nichts für Platz 4.
              </li>
              <li>Im Solo-Modus gibt es weder Einsatz noch Wertung.</li>
              <li>Wer ein laufendes Match verlässt, wird von einem Bot vertreten. Der Einsatz bleibt im Topf.</li>
              <li>Chips sind reines Spielgeld. Bist du pleite, füllen wir dein Konto kostenlos auf; dazu gibt es einen Tagesbonus.</li>
            </ul>
          </section>

          <section className="wide">
            <h2>Bankrott</h2>
            <p>
              Der Tycoon der Vorrunde muss seinen Titel verteidigen. Wird ein anderer Spieler als Erster fertig, ist der
              alte Tycoon sofort bankrott: Seine Karten sind weg, er wird Letzter der Runde und bekommt 0 Punkte.
            </p>
          </section>

          <section className="wide">
            <h2>Rang und Punkte</h2>
            <p>
              Nur Ranglisten-Matches (immer 3 Runden) verändern deine Rangpunkte. Du startest mit 1.000 Punkten. Nach dem
              Match gibt es <b>+30</b> für Platz 1, <b>+12</b> für Platz 2, <b>−12</b> für Platz 3 und <b>−30</b> für Platz 4.
              Sitzt du als einziger Mensch am Tisch, zählt alles nur halb.
            </p>
            <ol className="f-tiers">
              {TIER_STARTS.map((start, i) => (
                <li key={start}>
                  <RankBadge rating={start} />
                  <b>{tierFor(start).name}</b>
                  <span>{i === 0 ? 'bis 999' : `ab ${start.toLocaleString('de-DE')}`}</span>
                </li>
              ))}
            </ol>
            <p className="small f-starline">
              Jeder Rang hat drei Sterne <Stars rating={1250} />. Alle 100 Punkte gibt es einen Stern dazu, nach dem dritten
              folgt der nächste Rang.
            </p>
          </section>
        </article>
      }
    />
  );
}
