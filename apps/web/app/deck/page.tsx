import { PickerScreen } from '../../components/Meta';
import { en } from '../../components/strings';

export default function DeckPage() {
  return <PickerScreen screen="deck" title={en.deckTitle} strap={en.deckStrap} kinds={['cardBack', 'cardFace']} />;
}
