import { PickerScreen } from '../../components/Meta';
import { SAMPLE_DECK } from '../../components/meta-sample';

export default function DeckPage() {
  return <PickerScreen screen="deck" title="Deck" strap="Kartenrücken und Blatt" groups={SAMPLE_DECK} />;
}
